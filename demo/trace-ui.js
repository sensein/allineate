// Freehand region tracing in the Neuroglancer page (issue #21, first slice). Pilot glue between the viewer and the pure logic in
// trace.js (generated from packages/annotate/src/trace.ts):
//   capture  - in Trace mode a left-button drag on a 2-D cross-section panel records the pointer path in global coordinates
//              (through the panel's own inverse view matrix: any of the xy / xz / yz panels, any zoom); Esc cancels, release closes
//              the outline. Outlines drawn with Neuroglancer's own polyline tool in the "trace outlines" layer are filled on request.
//   fill     - Python in Pyodide (ng.trace.fill in demo/py/ng_prelude.py, numpy only; redefine it in the Python panel to change it)
//              rasterizes the closed outline on the plane, on the voxel grid of the label level.
//   output   - a painted segmentation layer per task ("trace: <task>"), served from memory by the service worker like the model
//              layers, accumulating strokes across planes, with undo / redo; the outlines as a polyline annotation layer; export and
//              re-import as label-schema JSON (docs/labels/SCHEMA.md; provenance source=human, tool=allineate.trace).
import { TraceStore, strokeEdit, viewportToDisplay, displayToGlobal, planeAxis, pathToPlane, constantAxis, fromLevelCoord, inPlaneAxes, AXIS_INDEX } from './trace.js';

// semantic tasks of the label schema and the classes each one allows (hwseg.labels TASKS); instance tasks are not traced here
export const TRACE_TASKS = { tissue: [4, 1, 254, 255], regions: [5, 6, 1, 254, 255], layers: [7, 8, 9, 10, 11, 12, 6, 1, 254, 255] };
export const CLASS_NAMES = { 1: 'background', 4: 'tissue', 5: 'cortex', 6: 'white_matter', 7: 'layer_1', 8: 'layer_2', 9: 'layer_3', 10: 'layer_4', 11: 'layer_5', 12: 'layer_6', 254: 'unknown', 255: 'ignore' };
const COLORS = { 1: '#7f7f7f', 4: '#5ac878', 5: '#ffa028', 6: '#3c8cff', 7: '#fde725', 8: '#aadc32', 9: '#5ec962', 10: '#21918c', 11: '#3b528b', 12: '#6e2896', 254: '#c8c8c8', 255: '#ff3c3c' };
const OUTLINES = 'trace outlines';
const MAX_BOX = 16e6;                                                            // voxels in one stroke's bounding box
const LINE_SHADER = 'void main() { setColor(defaultColor()); setLineWidth(1.5); setEndpointMarkerSize(0.0); setEndpointMarkerBorderWidth(0.0); }';

export function installTrace({ viewer, say, setLayerList, openSource, imageSource, segUrl, pyCall, here, segAlpha }) {
  let store = new TraceStore();
  const opt = { on: false, task: 'regions', cls: 5, mode: 'add', simplify: 0.5, smooth: 0, annotator: 'anonymous' };   // simplify: in label voxels
  let doc = Math.random().toString(36).slice(2, 10), grid = null, drawing = null, rebuilding = null, last = null, status = 'trace: off';
  const note = (t) => { status = t; say(t); };

  // ---- the label grid: one pyramid level of the image volume, fixed by the first stroke (or a loaded document)
  const names = () => { const cs = (viewer.coordinateSpace && viewer.coordinateSpace.value) || viewer.navigationState.position.coordinateSpace.value; return Array.from(cs.names); };
  const dimIdx = () => { const n = names(); return { x: n.indexOf('x'), y: n.indexOf('y'), z: n.indexOf('z') }; };
  async function makeGrid(level, srcSpec) {
    const s = await openSource(srcSpec), L0 = s.z.levels[0], l = Math.max(0, Math.min(s.z.top, level)), L = s.z.levels[l], f = 2 ** l;
    return { level: l, f, src: srcSpec, off: s.off.slice(), shape: L.shape.slice(), sp0: L0.sp.slice(), vs: L0.sp.map((v) => v * f), asset: srcSpec.ids.join('+') };
  }
  async function ensureGrid() {
    const j = viewer.state.toJSON(), src = imageSource(j);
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
  const keysOf = () => { const d = viewer.state.toJSON().dimensions || {}; return { d, keys: Object.keys(d) }; };
  function outlineAnnotation(e) {
    const s = e.stroke, [pa, pb] = inPlaneAxes(s.axis), { keys } = keysOf(), pos = Array.from(viewer.navigationState.position.value), g = grid;
    const at = (ax, v) => fromLevelCoord(v, g.off[AXIS_INDEX[ax]], g.f);
    const pts = [...s.vertices, s.vertices[0]].map(([a, b]) => keys.map((k, q) => (k === s.axis ? at(s.axis, s.index) : k === pa ? at(pa, a) : k === pb ? at(pb, b) : pos[q] || 0)));
    return { type: 'polyline', id: 'trace-' + e.id, points: pts, description: JSON.stringify({ trace: 1, doc, level: g.level, task: e.task, cls: s.cls, mode: s.mode }) };
  }
  function refreshLayers(drop = new Set()) {
    const tasks = new Set([...store.tasks(), ...Object.keys(TRACE_TASKS).filter((t) => (viewer.state.toJSON().layers || []).some((l) => l.name === 'trace: ' + t))]);
    setLayerList((cur) => {
      const old = cur.find((l) => l.name === OUTLINES), keep = ((old && old.annotations) || []).filter((a) => !/^trace-/.test(a.id || '') && !drop.has(a.id));
      const out = cur.filter((l) => l.name !== OUTLINES && !/^trace: /.test(l.name));
      if (grid) for (const t of tasks) {
        const P = { kind: 'trace', task: t, doc, level: grid.level, src: grid.src };
        out.push({ type: 'segmentation', name: 'trace: ' + t, source: segUrl(P, store.rev), selectedAlpha: segAlpha(), notSelectedAlpha: 0, tab: 'rendering',
          segmentColors: Object.fromEntries(TRACE_TASKS[t].map((c) => [c, COLORS[c]])) });
      }
      const { d, keys } = keysOf(), ann = [...keep, ...(grid ? store.edits.filter((e) => e.stroke && e.stroke.vertices.length >= 3).map(outlineAnnotation) : [])];
      if (opt.on || ann.length || old) out.push({ type: 'annotation', name: OUTLINES, annotationColor: '#ffe14d', shader: LINE_SHADER,
        source: { url: 'local://annotations', transform: { outputDimensions: Object.fromEntries(keys.map((k) => [k, d[k]])) } }, annotations: ann });
      return out;
    });
  }

  // ---- one outline (global points on a plane) -> filled stroke
  async function addOutline(points, axis, spec, { simplify = opt.simplify, smooth = opt.smooth, refresh = true } = {}) {
    const g = await ensureGrid(), { index, vertices } = pathToPlane(points, axis, dimIdx(), g.off, g.f), ai = AXIS_INDEX[axis], [pa, pb] = inPlaneAxes(axis);
    if (vertices.length < 3) { note('trace: outline too short'); return null; }
    if (index < 0 || index >= g.shape[ai]) { note('trace: the plane is outside the volume'); return null; }
    let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity]; for (const v of vertices) { lo = [Math.min(lo[0], v[0]), Math.min(lo[1], v[1])]; hi = [Math.max(hi[0], v[0]), Math.max(hi[1], v[1])]; }
    if ((hi[0] - lo[0] + 2) * (hi[1] - lo[1] + 2) > MAX_BOX) { note(`trace: this outline spans more than ${MAX_BOX / 1e6}M voxels at label level ${g.level}; zoom in, or clear and start at a coarser zoom`); return null; }
    const shape = [g.shape[AXIS_INDEX[pa]], g.shape[AXIS_INDEX[pb]]], spacing = [g.vs[AXIS_INDEX[pa]], g.vs[AXIS_INDEX[pb]]], simplifyUm = simplify * Math.min(...spacing);
    const r = await fill(vertices, shape, spacing, simplifyUm, smooth);
    let n = 0; for (const v of r.mask) n += v ? 1 : 0;
    if (!n) { note('trace: the outline encloses no voxel centre'); return null; }
    const e = strokeEdit(store.newId(), spec.task, spec.mode, spec.cls, axis, index, r.a0, r.b0, r.h, r.w, r.mask, r.vertices, { simplify_um: +simplifyUm.toFixed(4), smooth });
    store.add(e); last = { id: e.id, task: e.task, cls: spec.cls, mode: spec.mode, axis, index, a0: r.a0, b0: r.b0, h: r.h, w: r.w, voxels: n, vertices: r.vertices, level: g.level };
    if (refresh) refreshLayers();
    note(`trace: ${spec.mode === 'add' ? 'filled' : 'erased'} ${n} voxels of ${CLASS_NAMES[spec.cls] || spec.cls} on ${axis} plane ${index} (level ${g.level}, ${store.edits.length} edits)`);
    return e;
  }

  // ---- pointer capture on the cross-section panels
  const slicePanelAt = (t) => [...viewer.display.panels].find((p) => p.sliceView && p.element && p.element.contains(t));
  function pointerGlobal(panel, cx, cy) {
    const el = panel.element, pp = panel.sliceView.projectionParameters.value, r = el.getBoundingClientRect();
    const sx = pp.logicalWidth && el.clientWidth ? pp.logicalWidth / el.clientWidth : 1, sy = pp.logicalHeight && el.clientHeight ? pp.logicalHeight / el.clientHeight : 1;
    const dx = (cx - (r.left + el.clientLeft + el.clientWidth / 2)) * sx, dy = (cy - (r.top + el.clientTop + el.clientHeight / 2)) * sy;
    return displayToGlobal(viewportToDisplay(pp.invViewMatrix, dx, dy), viewer.navigationState.position.value, viewer.navigationState.pose.displayDimensions.value.displayDimensionIndices);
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
    const pp = panel.sliceView.projectionParameters.value, axis = planeAxis(pp.viewportNormalInGlobalCoordinates, viewer.navigationState.pose.displayDimensions.value.displayDimensionIndices, names());
    stop(ev); if (!axis) { note('trace: draw on an x-y, x-z or y-z panel (this one is oblique)'); return; }
    drawing = { panel, axis, pts: [], scr: [], ov: overlay(panel), spec: { task: opt.task, cls: opt.cls, mode: opt.mode } }; addPoint(ev);
  }, true);
  window.addEventListener('mousemove', (ev) => { if (drawing) { addPoint(ev); stop(ev); } }, true);
  window.addEventListener('mouseup', (ev) => {
    if (!drawing) return; stop(ev); addPoint(ev); const d = endDrawing();
    addOutline(d.pts, d.axis, d.spec).catch((e) => note('trace error: ' + (e.message || e)));
  }, true);
  window.addEventListener('keydown', (ev) => {
    if (drawing && ev.key === 'Escape') { endDrawing(); stop(ev); note('trace: cancelled'); return; }
    if (!opt.on || !(ev.ctrlKey || ev.metaKey) || /input|textarea|select/i.test((ev.target && ev.target.tagName) || '')) return;
    const k = ev.key.toLowerCase(); if (k === 'z' && !ev.shiftKey) { stop(ev); api.undo(); } else if (k === 'y' || (k === 'z' && ev.shiftKey)) { stop(ev); api.redo(); }
  }, true);

  // ---- a shared link: rebuild the painted layer from the outlines stored in the view state (the fill is ours, not code from the link)
  async function rebuild(P) {
    const layer = (viewer.state.toJSON().layers || []).find((l) => l.name === OUTLINES), ann = ((layer && layer.annotations) || []).map((a) => { try { return { a, m: JSON.parse(a.description || '') }; } catch (e) { return null; } })
      .filter((x) => x && x.m && x.m.trace && x.m.doc === P.doc);
    doc = P.doc; grid = await makeGrid(P.level, P.src); const idx = dimIdx();
    for (const { a, m } of ann) { const pts = a.points.slice(0, -1), ax = constantAxis(pts, idx, 0.1); if (ax) await addOutline(pts, ax, { task: m.task, cls: m.cls, mode: m.mode }, { simplify: 0, smooth: 0, refresh: false }); }
    note(`trace: rebuilt ${store.edits.length} strokes from the link's outlines`);
  }
  async function serve(P, x0, x1, y0, y1, z0, z1, vo) {
    if (P.doc !== doc && !store.edits.length && !rebuilding) rebuilding = rebuild(P).catch((e) => note('trace: could not rebuild the link\'s labels: ' + (e.message || e)));
    if (rebuilding) await rebuilding;                                             // every chunk waits for the whole rebuild
    if (P.doc !== doc) return new Uint32Array((x1 - x0) * (y1 - y0) * (z1 - z0));
    return store.render(P.task, x0 - vo[0], x1 - vo[0], y0 - vo[1], y1 - vo[1], z0 - vo[2], z1 - vo[2]);
  }

  // ---- export / import (label schema JSON)
  function volumeDict() {
    const g = grid; return { shape: g.shape, voxel_size_um: g.vs, origin_um: g.off.map((o, a) => (o + 0.5 * g.f) * g.sp0[a]), level: g.level, dandiset: '000108', asset: g.asset };
  }
  async function exportJson() {
    if (!grid || !store.edits.length) throw new Error('nothing traced yet');
    let off = 0; const meta = store.edits.map((e) => { const m = { task: e.task, box: e.box, fill: e.fill, offset: off, length: e.data.length, ...(e.stroke ? { stroke: e.stroke } : {}), ...(e.prov ? { prov: e.prov } : {}) }; off += e.data.length; return m; });
    const data = new Uint8Array(off); let o = 0; for (const e of store.edits) { data.set(e.data, o); o += e.data.length; }
    return pyCall(async (py) => { await withLabels(py); const fn = py.pyimport('ng').trace.document_js; try { return fn(JSON.stringify(volumeDict()), JSON.stringify(meta), data, opt.annotator || 'anonymous', doc); } finally { fn.destroy(); } });
  }
  async function loadJson(text) {
    const d = JSON.parse(text), lab = d.schema === 'hwseg.project' ? d.labels : d, vol = lab && lab.volume; if (!vol) throw new Error('not a label document (docs/labels/SCHEMA.md)');
    const src = imageSource(viewer.state.toJSON());
    if (vol.asset && vol.asset !== src.ids.join('+')) throw new Error(`these labels belong to another volume (${vol.asset.slice(0, 40)}...)`);
    if (grid && store.edits.length && grid.level !== vol.level) throw new Error(`labels are at level ${vol.level}, the traced labels at level ${grid.level}: clear first`);
    if (!grid || !store.edits.length) grid = await makeGrid(vol.level, src);
    if (String(grid.shape) !== String(vol.shape)) throw new Error(`label grid ${vol.shape} does not match level ${grid.level} of this volume (${grid.shape})`);
    const r = await pyCall(async (py) => { await withLabels(py); const fn = py.pyimport('ng').trace.load_js, t = fn(text);
      try { const meta = JSON.parse(t.get(0)), m = t.get(1), b = m.getBuffer('u8'); const data = b.data.slice(); b.release(); m.destroy(); return { meta, data }; } finally { t.destroy(); fn.destroy(); } });
    const edits = r.meta.blocks.map((b) => ({ id: store.newId(), task: b.task, box: b.box, data: r.data.slice(b.offset, b.offset + b.length), fill: null, prov: b.prov }));
    for (const o of r.meta.outlines) if (TRACE_TASKS[o.task]) edits.push({ id: store.newId(), task: o.task, box: [0, 0, 0, 0, 0, 0], data: new Uint8Array(0), fill: o.mode === 'subtract' ? 0 : o.cls, stroke: { cls: o.cls, mode: o.mode, axis: o.axis, index: o.index, vertices: o.vertices } });
    store.add(...edits); refreshLayers(); note(`trace: loaded ${r.meta.blocks.length} label blocks and ${r.meta.outlines.length} outlines (level ${grid.level})`);
    return { blocks: r.meta.blocks.length, outlines: r.meta.outlines.length };
  }

  // ---- outlines drawn with Neuroglancer's polyline tool in the "trace outlines" layer
  async function fillPolylines() {
    const layer = (viewer.state.toJSON().layers || []).find((l) => l.name === OUTLINES), idx = dimIdx(), used = new Set(); let n = 0;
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
    clear() { store = new TraceStore(); grid = null; doc = Math.random().toString(36).slice(2, 10); refreshLayers(); note('trace: cleared; the next stroke picks the label level from the zoom'); },
    counts: (task = opt.task) => store.counts(task),
    info: () => ({ grid: grid && { level: grid.level, shape: grid.shape, vs: grid.vs, off: grid.off }, edits: store.edits.length, doc, last }),
    trace: (points, axis, spec = {}) => addOutline(points, axis, { task: opt.task, cls: opt.cls, mode: opt.mode, ...spec }),    // scripted strokes (global points)
    fillPolylines, exportJson, loadJson,
  };
  return { api, serve };
}
