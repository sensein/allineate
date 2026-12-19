// Freehand region tracing in the Neuroglancer page (issue #21, first slice). Pilot glue between the viewer and the pure logic in
// trace.js (generated from packages/annotate/src/trace.ts). It reads the view and changes layers through the viewer core
// (core.js, issue #3), never through Neuroglancer's internals:
//   capture  - in Trace mode a left-button drag on a 2-D cross-section panel records the pointer path in global coordinates
//              (through the panel's own inverse view matrix: any of the xy / xz / yz panels, any zoom); Esc cancels, release closes
//              the outline. Outlines drawn with Neuroglancer's own polyline tool in the "trace outlines" layer are filled on request.
//   fill     - Python in Pyodide (ng.trace.fill in demo/py/ng_prelude.py, numpy only; redefine it in the Python panel to change it)
//              rasterizes the closed outline on the plane, on the voxel grid of the label level.
//   output   - a painted segmentation layer per task ("trace: <task>"), served from memory by the service worker like the model
//              layers, accumulating strokes across planes, with undo / redo; the outlines as a polyline annotation layer; export and
//              re-import as label-schema JSON (docs/labels/SCHEMA.md; provenance source=human, tool=allineate.trace).
import { TraceStore, strokeEdit, changedVoxels, viewportToDisplay, displayToGlobal, planeAxis, pathToPlane, constantAxis, fromLevelCoord, inPlaneAxes, AXIS_INDEX, outlineSkipReason, taskBounds } from './trace.js';

// semantic tasks of the label schema and the classes each one allows (hwseg.labels TASKS); instance tasks are not traced here
export const TRACE_TASKS = { tissue: [4, 1, 254, 255], regions: [5, 6, 1, 254, 255], layers: [7, 8, 9, 10, 11, 12, 6, 1, 254, 255] };
export const CLASS_NAMES = { 1: 'background', 4: 'tissue', 5: 'cortex', 6: 'white_matter', 7: 'layer_1', 8: 'layer_2', 9: 'layer_3', 10: 'layer_4', 11: 'layer_5', 12: 'layer_6', 254: 'unknown', 255: 'ignore' };
const COLORS = { 1: '#7f7f7f', 4: '#5ac878', 5: '#ffa028', 6: '#3c8cff', 7: '#fde725', 8: '#aadc32', 9: '#5ec962', 10: '#21918c', 11: '#3b528b', 12: '#6e2896', 254: '#c8c8c8', 255: '#ff3c3c' };
const OUTLINES = 'trace outlines';
const MAX_BOX = 16e6;                                                            // voxels in one stroke's bounding box
const MAX_VERTICES = 10000;                                                      // vertices in one outline
const LINK_MAX_OUTLINES = 500, LINK_MAX_VOXELS = 64e6;                           // a shared link's rebuild: outlines, and their bounding boxes in total
const LINE_SHADER = 'void main() { setColor(defaultColor()); setLineWidth(1.5); setEndpointMarkerSize(0.0); setEndpointMarkerBorderWidth(0.0); }';

// linkGate(P, { outlines, voxels }, id): asked before a link's outlines are redrawn (issue #69); throws (a 403) while the person has not
// agreed, i.e. beyond the automatic budget of the hook's RunBudget. Drawing loads Python (Pyodide) and fills on the main thread.
export function installTrace({ core, say, openSource, imageSource, segUrl, segSource, pyCall, here, segAlpha, linkGate = () => {} }) {
  const setLayerList = (mutate) => core.setLayers(mutate);                       // only the layer list: view, layout, display dimensions stay
  let store = new TraceStore();
  const opt = { on: false, task: 'regions', cls: 5, mode: 'add', simplify: 0.5, smooth: 0, annotator: 'anonymous' };   // simplify: in label voxels
  let doc = Math.random().toString(36).slice(2, 10), grid = null, drawing = null, rebuilding = null, last = null, lastTry = null, rebuildLog = [], status = 'trace: off', linkNote = '';
  const nonce = Math.random().toString(36).slice(2, 6);                          // layer URL revisions differ between page sessions (a link's rev is not ours)
  const bases = new Map(); let nextBase = 1;                                     // loaded label documents (their text), by id; re-export starts from them
  const note = (t) => { status = t; say(t); };

  // ---- the label grid: one pyramid level of the image volume, fixed by the first stroke (or a loaded document)
  const names = () => core.dimensionNames();
  // the global x / y / z indices; while the layer list is being rebuilt the coordinate space is briefly empty, so keep the last full set
  let dimsSeen = null;
  const dimIdx = () => { const n = names(), d = { x: n.indexOf('x'), y: n.indexOf('y'), z: n.indexOf('z') }; if (d.x >= 0 && d.y >= 0 && d.z >= 0) dimsSeen = d; return dimsSeen || d; };
  async function makeGrid(level, srcSpec) {
    const s = await openSource(srcSpec), L0 = s.z.levels[0], l = Math.max(0, Math.min(s.z.top, level)), L = s.z.levels[l], f = 2 ** l;
    return { level: l, f, src: srcSpec, off: s.off.slice(), shape: L.shape.slice(), sp0: L0.sp.slice(), vs: L0.sp.map((v) => v * f), asset: srcSpec.ids.join('+'), z: s.z };
  }
  async function ensureGrid() {
    const j = core.state(), src = imageSource(j);
    if (grid) { if (grid.asset !== src.ids.join('+')) throw new Error('these labels belong to another volume: clear them (or reload the page) first'); return grid; }
    const d = j.dimensions || {}, s = await openSource(src), umPerPx = (j.crossSectionScale || 1) * ((d.x && d.x[0]) || 1e-6) * 1e6;
    let lv = 0; for (let l = 0; l <= s.z.top; l++) if (s.z.levels[l].sp[2] <= umPerPx) lv = l;      // about one voxel per screen pixel, as ng.read() picks
    grid = await makeGrid(lv, src); return grid;
  }

  // ---- Python
  const fill = (vertices, shape, spacing, simplifyUm, smooth) => pyCall((py) => {
    const fn = py.pyimport('ng').trace.fill_js, t = fn(JSON.stringify({ vertices, shape, spacing, simplify_um: simplifyUm, smooth }));
    try { const meta = JSON.parse(t.get(0)), m = t.get(1), b = m.getBuffer('u8'); const mask = b.data.slice(); b.release(); m.destroy(); return { ...meta, mask }; }
    finally { t.destroy(); fn.destroy(); }
  });
  let labelsLoaded = false;
  async function withLabels(py) {                                                // hwseg.labels (the #10 schema library) into Pyodide's file system
    if (labelsLoaded) return; const txt = await (await fetch(new URL('py/hwseg/labels.py', here).href)).text();
    const D = '/opt/allineate';                                                  // a directory of Pyodide's in-memory file system
    py.FS.mkdirTree(D + '/hwseg'); py.FS.writeFile(D + '/hwseg/__init__.py', ''); py.FS.writeFile(D + '/hwseg/labels.py', txt);
    py.runPython(`import sys, importlib\nif '${D}' not in sys.path: sys.path.insert(0, '${D}')\nimportlib.invalidate_caches()`); labelsLoaded = true;
  }

  // ---- layers: painted volume per task + outlines
  const keysOf = () => { const d = core.state().dimensions || {}; return { d, keys: Object.keys(d) }; };
  function outlineAnnotation(e) {
    const s = e.stroke, [pa, pb] = inPlaneAxes(s.axis), { keys } = keysOf(), pos = core.position(), g = grid;
    const at = (ax, v) => fromLevelCoord(v, g.off[AXIS_INDEX[ax]], g.f);
    const pts = [...s.vertices, s.vertices[0]].map(([a, b]) => keys.map((k, q) => (k === s.axis ? at(s.axis, s.index) : k === pa ? at(pa, a) : k === pb ? at(pb, b) : pos[q] || 0)));
    const m = { trace: 1, doc, level: g.level, task: e.task, cls: s.cls, mode: s.mode, ...(e.loaded ? { loaded: 1 } : {}), ...(s.params && s.params.custom_fill ? { custom_fill: 1 } : {}) };
    return { type: 'polyline', id: 'trace-' + e.id, points: pts, description: JSON.stringify(m) };
  }
  const hasLoaded = () => store.edits.some((e) => e.loaded);
  function refreshLayers(drop = new Set(), { segOnly = false } = {}) {
    const tasks = new Set([...store.edits.filter((e) => e.data.length || e.stroke).map((e) => e.task), ...Object.keys(TRACE_TASKS).filter((t) => (core.state().layers || []).some((l) => l.name === 'trace: ' + t))]);
    setLayerList((cur) => {
      const old = cur.find((l) => l.name === OUTLINES), keep = ((old && old.annotations) || []).filter((a) => !/^trace-/.test(a.id || '') && !drop.has(a.id));
      const out = cur.filter((l) => (segOnly || l.name !== OUTLINES) && !/^trace: /.test(l.name)), loaded = hasLoaded();
      if (grid) for (const t of tasks) {
        const P = { kind: 'trace', task: t, doc, level: grid.level, src: grid.src, ...(loaded ? { loaded: 1 } : {}) };
        out.push({ type: 'segmentation', name: 'trace: ' + t, source: segSource(segUrl(P, nonce + store.rev), grid.off, grid.level, grid.z), selectedAlpha: segAlpha(), notSelectedAlpha: 0, tab: 'rendering',
          segmentColors: Object.fromEntries(TRACE_TASKS[t].map((c) => [c, COLORS[c]])) });
      }
      if (segOnly) return out;
      const { d, keys } = keysOf(), ann = [...keep, ...(grid ? store.edits.filter((e) => e.stroke && e.stroke.vertices.length >= 3).map(outlineAnnotation) : [])];
      if (opt.on || ann.length || old) out.push({ type: 'annotation', name: OUTLINES, annotationColor: '#ffe14d', shader: LINE_SHADER,
        source: { url: 'local://annotations', transform: { outputDimensions: Object.fromEntries(keys.map((k) => [k, d[k]])) } }, annotations: ann });
      return out;
    });
  }

  // ---- one outline (global points on a plane) -> filled stroke
  let failWhy = '';
  const fail = (msg) => { failWhy = msg.replace(/^trace: /, ''); note(msg); return null; };
  async function addOutline(points, axis, spec, { simplify = opt.simplify, smooth = opt.smooth, refresh = true, budget = null, quiet = false } = {}) {
    failWhy = '';
    const g = await ensureGrid(), { index, vertices } = pathToPlane(points, axis, dimIdx(), g.off, g.f), ai = AXIS_INDEX[axis], [pa, pb] = inPlaneAxes(axis);
    if (vertices.length < 3) return fail('trace: outline too short');
    if (vertices.length > MAX_VERTICES) return fail(`trace: outline has ${vertices.length} points (limit ${MAX_VERTICES}); draw it in parts`);
    if (index < 0 || index >= g.shape[ai]) return fail('trace: the plane is outside the volume');
    let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity]; for (const v of vertices) { lo = [Math.min(lo[0], v[0]), Math.min(lo[1], v[1])]; hi = [Math.max(hi[0], v[0]), Math.max(hi[1], v[1])]; }
    const boxVox = (hi[0] - lo[0] + 2) * (hi[1] - lo[1] + 2);
    lastTry = { axis, index, lo: lo.map((v) => +v.toFixed(1)), hi: hi.map((v) => +v.toFixed(1)), shape: [g.shape[AXIS_INDEX[pa]], g.shape[AXIS_INDEX[pb]]], level: g.level, off: g.off };
    if (budget && boxVox > budget.left) { budget.hit = true; failWhy = 'voxel budget'; return null; }
    if (budget) budget.left -= boxVox;
    if (boxVox > MAX_BOX) return fail(`trace: this outline spans more than ${MAX_BOX / 1e6}M voxels at label level ${g.level}; zoom in, or clear and start at a coarser zoom`);
    const shape = [g.shape[AXIS_INDEX[pa]], g.shape[AXIS_INDEX[pb]]], spacing = [g.vs[AXIS_INDEX[pa]], g.vs[AXIS_INDEX[pb]]], simplifyUm = simplify * Math.min(...spacing);
    const r = await fill(vertices, shape, spacing, simplifyUm, smooth);
    let n = 0; for (const v of r.mask) n += v ? 1 : 0;
    if (!n) return fail('trace: the outline encloses no voxel centre');
    const e = strokeEdit(store.newId(), spec.task, spec.mode, spec.cls, axis, index, r.a0, r.b0, r.h, r.w, r.mask, r.vertices, { simplify_um: +simplifyUm.toFixed(4), smooth, ...(r.custom_fill ? { custom_fill: true } : {}) });
    const changed = changedVoxels(store.edits, e);                               // voxels whose label the stroke changes; n: voxels inside the outline
    store.add(e); last = { id: e.id, task: e.task, cls: spec.cls, mode: spec.mode, axis, index, a0: r.a0, b0: r.b0, h: r.h, w: r.w, voxels: changed, inside: n, vertices: r.vertices, level: g.level };
    if (refresh) refreshLayers();
    if (!quiet) note(`trace: ${spec.mode === 'add' ? 'filled' : 'erased'} ${changed} voxels of ${CLASS_NAMES[spec.cls] || spec.cls} on ${axis} plane ${index} `
      + `(${changed === n ? '' : `${n} inside the outline; `}level ${g.level}, ${store.edits.length} edits)`);
    return e;
  }

  // ---- pointer capture on the cross-section panels
  const slicePanelAt = (t) => core.slicePanelAt(t);
  function pointerGlobal(panel, cx, cy) {
    const el = panel.element, pp = panel.projection(), r = el.getBoundingClientRect();
    const sx = pp.logicalWidth && el.clientWidth ? pp.logicalWidth / el.clientWidth : 1, sy = pp.logicalHeight && el.clientHeight ? pp.logicalHeight / el.clientHeight : 1;
    const dx = (cx - (r.left + el.clientLeft + el.clientWidth / 2)) * sx, dy = (cy - (r.top + el.clientTop + el.clientHeight / 2)) * sy;
    return displayToGlobal(viewportToDisplay(pp.invViewMatrix, dx, dy), core.position(), core.displayDimensionIndices());
  }
  function overlay(panel) {
    const r = panel.element.getBoundingClientRect(), NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), line = document.createElementNS(NS, 'polyline');
    svg.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;pointer-events:none;z-index:10000`;
    line.setAttribute('fill', opt.mode === 'add' ? 'rgba(255,225,77,.15)' : 'rgba(255,60,60,.15)'); line.setAttribute('stroke', opt.mode === 'add' ? '#ffe14d' : '#ff3c3c'); line.setAttribute('stroke-width', '1.5');
    svg.append(line); document.body.append(svg); return { svg, line, r };
  }
  function addPoint(ev) {
    drawing.pts.push(pointerGlobal(drawing.panel, ev.clientX, ev.clientY)); drawing.scr.push(`${(ev.clientX - drawing.ov.r.left).toFixed(1)},${(ev.clientY - drawing.ov.r.top).toFixed(1)}`);
    drawing.ov.line.setAttribute('points', drawing.scr.join(' '));
  }
  const stop = (ev) => { ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation(); };
  const endDrawing = () => { if (drawing) drawing.ov.svg.remove(); const d = drawing; drawing = null; return d; };
  window.addEventListener('mousedown', (ev) => {
    if (!opt.on || ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.altKey) return; const panel = slicePanelAt(ev.target); if (!panel) return;
    const axis = planeAxis(panel.projection().viewportNormal, core.displayDimensionIndices(), names());
    stop(ev); if (!axis) { note('trace: draw on an x-y, x-z or y-z panel (this one is oblique)'); return; }
    drawing = { panel, axis, pts: [], scr: [], ov: overlay(panel), spec: { task: opt.task, cls: opt.cls, mode: opt.mode } }; addPoint(ev);
  }, true);
  const cancel = (why) => { if (drawing) { endDrawing(); note('trace: ' + why); } };
  window.addEventListener('mousemove', (ev) => {
    if (!drawing) return;
    if (ev.buttons === 0) { cancel('the button was released outside the view: stroke cancelled'); return; }   // no mouseup reached this page
    addPoint(ev); stop(ev);
  }, true);
  window.addEventListener('blur', () => cancel('the view lost focus: stroke cancelled'));
  window.addEventListener('mouseup', (ev) => {
    if (!drawing) return; stop(ev); addPoint(ev); const d = endDrawing();
    addOutline(d.pts, d.axis, d.spec).catch((e) => note('trace error: ' + (e.message || e)));
  }, true);
  window.addEventListener('keydown', (ev) => {
    if (drawing && ev.key === 'Escape') { stop(ev); cancel('cancelled'); return; }
    if (!opt.on || !(ev.ctrlKey || ev.metaKey) || /input|textarea|select/i.test((ev.target && ev.target.tagName) || '')) return;
    const k = ev.key.toLowerCase(); if (k === 'z' && !ev.shiftKey) { stop(ev); api.undo(); } else if (k === 'y' || (k === 'z' && ev.shiftKey)) { stop(ev); api.redo(); }
  }, true);

  // ---- a shared link: rebuild the painted layer from the outlines stored in the view state (the fill is this page's default
  // ng.trace.fill, never code from the link). Bounded: whitelisted label sets / classes / modes only, at most LINK_MAX_OUTLINES
  // outlines of at most MAX_VERTICES points and LINK_MAX_VOXELS bounding-box voxels in total; outlines of labels loaded from a
  // file are never filled (their voxels travel in the exported JSON). Chunks are served as strokes arrive (the layer URL is
  // bumped as the rebuild goes), and a failed rebuild can be retried.
  // A failed rebuild is tried again on a later chunk request, 5 s after the failure, at most MAX_REBUILD_TRIES times (issue #69).
  const MAX_REBUILD_TRIES = 3;
  let failedAt = 0, tries = 0, gaveUp = false; const foreign = new Set();
  /** the outlines of document P.doc in the view's outline layer, with their metadata */
  function linkItems(P) {
    const layer = (core.state().layers || []).find((l) => l.name === OUTLINES);
    return ((layer && layer.annotations) || []).map((a) => { try { return { a, m: JSON.parse(a.description || '') }; } catch (e) { return null; } })
      .filter((x) => x && x.m && x.m.trace && x.m.doc === P.doc);
  }
  /** outlines a rebuild would fill and their bounding boxes in label voxels at the label level (for the automatic budget) */
  function estimate(items, level) {
    const idx = dimIdx(), f = 2 ** Math.max(0, Math.round(+level) || 0); let outlines = 0, voxels = 0;
    for (const { a, m } of items) {
      if (outlineSkipReason(m, TRACE_TASKS) || !Array.isArray(a.points) || a.points.length < 4) continue;
      const pts = a.points.slice(0, -1), ax = constantAxis(pts, idx, 0.1); if (!ax) continue;
      const span = (i) => { let lo = Infinity, hi = -Infinity; for (const p of pts) { lo = Math.min(lo, p[i]); hi = Math.max(hi, p[i]); } return (hi - lo) / f + 2; };
      const [pa, pb] = inPlaneAxes(ax); outlines++; voxels += span(idx[pa]) * span(idx[pb]);
    }
    return { outlines: Math.min(outlines, LINK_MAX_OUTLINES), voxels: Math.round(voxels) };
  }
  function startRebuild(P) {
    const prev = { store, doc, grid };
    let started; const startedP = new Promise((r) => { started = r; });
    const done = (async () => {
      const items = linkItems(P);
      if (!items.length) { foreign.add(P.doc); started(); return; }               // a request for labels this view does not hold (e.g. a stale one from a previous view): leave this page's labels alone
      const skipped = {}; let ok = [];
      for (const x of items) {
        const why = outlineSkipReason(x.m, TRACE_TASKS) || (!Array.isArray(x.a.points) || x.a.points.length < 4 ? 'too few points' : x.a.points.length > MAX_VERTICES + 1 ? `more than ${MAX_VERTICES} points` : null);
        if (why) skipped[why] = (skipped[why] || 0) + 1; else ok.push(x);
      }
      if (ok.length > LINK_MAX_OUTLINES) { skipped[`over the limit of ${LINK_MAX_OUTLINES} outlines per link`] = ok.length - LINK_MAX_OUTLINES; ok = ok.slice(0, LINK_MAX_OUTLINES); }
      store = new TraceStore(); doc = P.doc; grid = await makeGrid(P.level, P.src); started();
      const idx = dimIdx(), budget = { left: LINK_MAX_VOXELS, hit: false }; let n = 0, lastRefresh = Date.now();
      for (const { a, m } of ok) {
        const pts = a.points.slice(0, -1), ax = constantAxis(pts, idx, 0.1);
        if (!ax) { skipped['not on an x-y, x-z or y-z plane'] = (skipped['not on an x-y, x-z or y-z plane'] || 0) + 1; continue; }
        if (await addOutline(pts, ax, { task: m.task, cls: m.cls, mode: m.mode }, { simplify: 0, smooth: 0, refresh: false, budget, quiet: true })) n++;
        else if (!budget.hit) { const why = failWhy.replace(/[;(].*/, '').trim() || 'not filled'; skipped[why] = (skipped[why] || 0) + 1; rebuildLog.push({ id: a.id, axis: ax, why }); }
        if (budget.hit) { skipped[`over the link limit of ${LINK_MAX_VOXELS / 1e6}M voxels`] = ok.length - n; break; }
        if (Date.now() - lastRefresh > 1500) { lastRefresh = Date.now(); refreshLayers(new Set(), { segOnly: true }); note(`trace: redrawing the link's labels, ${n} of ${ok.length} outlines...`); }
      }
      const custom = ok.some((x) => x.m.custom_fill), sk = Object.entries(skipped).map(([k, v]) => `${v} ${k}`).join(', ');
      linkNote = [P.loaded || skipped['loaded from a label file'] ? 'this link was made after loading labels from a file: those labels are not in links (load the exported JSON instead)' : '',
        custom ? 'some outlines were filled with a custom ng.trace.fill; the link redraws them with the default fill' : ''].filter(Boolean).join('; ');
      refreshLayers(new Set(), { segOnly: true });
      note(`trace: redrew ${n} strokes from the link's outlines${sk ? ` (skipped: ${sk})` : ''}${linkNote ? '. Note: ' + linkNote : ''}`);
    })();
    rebuilding = { started: Promise.race([startedP, done]), done };
    done.then(() => { if (foreign.has(P.doc)) rebuilding = null; }, () => {});
    done.then(() => { tries = 0; }, () => {});
    done.catch((e) => { failedAt = Date.now(); store = prev.store; doc = prev.doc; grid = prev.grid; rebuilding = null; started(); note(`trace: could not redraw the link's labels (${tries < MAX_REBUILD_TRIES ? 'will retry' : 'gave up'}): ` + (e.message || e)); });
  }
  async function serve(P, x0, x1, y0, y1, z0, z1, vo, id) {
    if (P.doc !== doc && !foreign.has(P.doc) && !store.edits.length && !rebuilding && Date.now() - failedAt > 5000) {
      if (tries >= MAX_REBUILD_TRIES) { if (!gaveUp) { gaveUp = true; note(`trace: could not redraw the link's labels in ${MAX_REBUILD_TRIES} attempts; reload the page to try again`); } }
      else { const items = linkItems(P); if (items.length) linkGate(P, estimate(items, P.level), id); tries++; startRebuild(P); }   // linkGate throws while the person has not agreed
    }
    if (rebuilding) await rebuilding.started.catch(() => {});
    if (P.doc !== doc) return new Uint32Array((x1 - x0) * (y1 - y0) * (z1 - z0));
    return store.render(P.task, x0 - vo[0], x1 - vo[0], y0 - vo[1], y1 - vo[1], z0 - vo[2], z1 - vo[2]);
  }

  // ---- export / import (label schema JSON)
  function volumeDict() {
    const g = grid; return { shape: g.shape, voxel_size_um: g.vs, origin_um: g.off.map((o, a) => (o + 0.5 * g.f) * g.sp0[a]), level: g.level, dandiset: '000108', asset: g.asset };
  }
  async function exportJson() {
    if (!grid || !store.edits.length) throw new Error('nothing traced yet');
    // a loaded document is the starting point and passes through untouched (ids, provenance, instance sets, points, boxes, ...);
    // only the edits made since are added on top
    const baseId = (store.edits.find((e) => e.loaded) || {}).loaded, own = store.edits.filter((e) => !e.loaded);
    let off = 0; const meta = own.map((e) => { const m = { task: e.task, box: e.box, fill: e.fill, offset: off, length: e.data.length, ...(e.stroke ? { stroke: e.stroke } : {}), ...(e.prov ? { prov: e.prov } : {}) }; off += e.data.length; return m; });
    const data = new Uint8Array(off); let o = 0; for (const e of own) { data.set(e.data, o); o += e.data.length; }
    return pyCall(async (py) => { await withLabels(py); const fn = py.pyimport('ng').trace.document_js;
      try { return fn(JSON.stringify(volumeDict()), JSON.stringify(meta), data, opt.annotator || 'anonymous', doc, baseId ? bases.get(baseId) : null); } finally { fn.destroy(); } });
  }
  async function loadJson(text) {
    const d = JSON.parse(text), lab = d.schema === 'hwseg.project' ? d.labels : d, vol = lab && lab.volume; if (!vol) throw new Error('not a label document (docs/labels/SCHEMA.md)');
    const src = imageSource(core.state());
    if (vol.asset && vol.asset !== src.ids.join('+')) throw new Error(`these labels belong to another volume (${vol.asset.slice(0, 40)}...)`);
    if (hasLoaded()) throw new Error('labels from a file are already loaded: export (or clear) first, then load the next file');
    if (grid && store.edits.length && grid.level !== vol.level) throw new Error(`labels are at level ${vol.level}, the traced labels at level ${grid.level}: clear first`);
    if (!grid || !store.edits.length) grid = await makeGrid(vol.level, src);
    if (String(grid.shape) !== String(vol.shape)) throw new Error(`label grid ${vol.shape} does not match level ${grid.level} of this volume (${grid.shape})`);
    const r = await pyCall(async (py) => { await withLabels(py); const fn = py.pyimport('ng').trace.load_js, t = fn(text);
      try { const meta = JSON.parse(t.get(0)), m = t.get(1), b = m.getBuffer('u8'); const data = b.data.slice(); b.release(); m.destroy(); return { meta, data }; } finally { t.destroy(); fn.destroy(); } });
    const bid = nextBase++; bases.set(bid, text);
    // loaded voxels are shown as blocks and loaded outlines drawn (never filled: they may be erase or ignore outlines whose voxels are
    // already in the blocks); both are marked, so export keeps the file as it was and links say they cannot carry them
    const edits = r.meta.blocks.map((b) => ({ id: store.newId(), task: b.task, box: b.box, data: r.data.slice(b.offset, b.offset + b.length), fill: null, prov: b.prov, loaded: bid }));
    for (const o of r.meta.outlines) if (TRACE_TASKS[o.task] && o.vertices.length >= 3) edits.push({ id: store.newId(), task: o.task, box: [0, 0, 0, 0, 0, 0], data: new Uint8Array(0), fill: null, loaded: bid, stroke: { cls: o.cls, mode: o.mode, axis: o.axis, index: o.index, vertices: o.vertices } });
    if (!edits.length) edits.push({ id: store.newId(), task: Object.keys(TRACE_TASKS)[0], box: [0, 0, 0, 0, 0, 0], data: new Uint8Array(0), fill: null, loaded: bid });   // keeps the file for export
    store.add(...edits); refreshLayers(); note(`trace: loaded ${r.meta.blocks.length} label blocks and ${r.meta.outlines.length} outlines (level ${grid.level}); links cannot carry loaded labels, export instead`);
    return { blocks: r.meta.blocks.length, outlines: r.meta.outlines.length };
  }

  // ---- outlines drawn with Neuroglancer's polyline tool in the "trace outlines" layer
  async function fillPolylines() {
    const layer = (core.state().layers || []).find((l) => l.name === OUTLINES), idx = dimIdx(), used = new Set(); let n = 0;
    for (const a of (layer && layer.annotations) || []) {
      if (a.type !== 'polyline' || /^trace-/.test(a.id || '')) continue;
      const pts = a.points.length > 3 && a.points[0].every((v, i) => Math.abs(v - a.points[a.points.length - 1][i]) < 1e-6) ? a.points.slice(0, -1) : a.points, ax = constantAxis(pts, idx, 0.5);
      if (!ax) { note('trace: a polyline is not on an x-y, x-z or y-z plane; skipped'); continue; }
      if (await addOutline(pts, ax, { task: opt.task, cls: opt.cls, mode: opt.mode }, { refresh: false })) { used.add(a.id); n++; }
    }
    refreshLayers(used); if (!n) note('trace: no polylines to fill (draw one with the polyline tool in the "trace outlines" layer)'); return n;
  }

  const api = {
    get status() { return status; }, get rev() { return store.rev; }, get canUndo() { return store.canUndo; }, get canRedo() { return store.canRedo; },
    set(o = {}) { const was = opt.on; Object.assign(opt, o); if (opt.on !== was) { note(opt.on ? 'trace: on - drag on a 2-D panel to outline a region; Esc cancels' : 'trace: off'); if (opt.on) refreshLayers(); } return { ...opt }; },
    options: () => ({ ...opt }),
    undo() { if (store.undo()) { refreshLayers(); note(`trace: undo (${store.edits.length} edits)`); return true; } return false; },
    redo() { if (store.redo()) { refreshLayers(); note(`trace: redo (${store.edits.length} edits)`); return true; } return false; },
    clear() { store = new TraceStore(); grid = null; bases.clear(); doc = Math.random().toString(36).slice(2, 10); refreshLayers(); note('trace: cleared; the next stroke picks the label level from the zoom'); },
    counts: (task = opt.task) => store.counts(task),
    info: () => ({ grid: grid && { level: grid.level, shape: grid.shape, vs: grid.vs, off: grid.off }, edits: store.edits.length, doc, last, loaded: hasLoaded(), drawing: !!drawing, linkNote, lastTry, rebuildLog }),
    bounds: (task = opt.task) => taskBounds(store.edits, task),
    valueAt: (task, z, y, x) => store.render(task, x, x + 1, y, y + 1, z, z + 1)[0],
    trace: (points, axis, spec = {}) => addOutline(points, axis, { task: opt.task, cls: opt.cls, mode: opt.mode, ...spec }),    // scripted strokes (global points)
    fillPolylines, exportJson, loadJson,
  };
  return { api, serve };
}
