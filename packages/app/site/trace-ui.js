// Tracing in the Neuroglancer page (issue #21; vector shapes, issue #145). Pilot glue between the viewer and the pure logic in
// trace.js (generated from packages/annotate/src/trace.ts). It reads the view and changes layers through the viewer core
// (core.js, issue #3), never through Neuroglancer's internals:
//   shapes   - every annotation is a vector shape bound to one plane (axis, plane index, label level): an open line, a closed
//              polygon or a freehand closed region. The vertices are the source of truth; the fill of a closed shape is derived.
//   capture  - in Trace mode, on a 2-D cross-section panel (pointer through the panel's own inverse view matrix: any of the
//              xy / xz / yz panels, any zoom). Tool "freehand": drag, release closes. Tool "line": drag for a freehand line, or
//              click to place vertices. Tool "polygon": click to place vertices. Placing by clicks: double-click or Enter
//              finishes (a click on the first vertex closes a polygon too), Backspace removes the last vertex, Esc cancels.
//              Outlines drawn with Neuroglancer's own polyline tool in the "trace outlines" layer are filled on request.
//   edit     - tool "edit" (issue #147): click a shape on its own plane to select it; drag a vertex; press on an edge to insert a
//              vertex (and drag it); double-click a vertex, or Delete, to delete it (Delete with no vertex chosen deletes the
//              shape); drag inside a closed shape (or Shift-drag on any part) to move the whole shape; Esc deselects. Simplify
//              and open / close act on the selection (api.edit). Each edit is one undo step, the fill is derived again, and the
//              shape keeps its plane.
//   fill     - Python in Pyodide (ng.trace.fill in packages/app/site/py/ng_prelude.py, numpy only; redefine it in the Python panel to change it)
//              rasterizes a closed shape with fill on, on its plane, on the voxel grid of the label level. Lines never fill.
//   output   - a painted segmentation layer per task ("trace: <task>"), served from memory by the service worker like the model
//              layers, accumulating strokes across planes, with undo / redo; the outlines as a polyline annotation layer; export and
//              re-import as label-schema JSON (docs/labels/SCHEMA.md; provenance source=human, tool=allineate.trace).
import { TraceStore, renderBox, shapeEdit, changedVoxels, viewportToDisplay, displayToGlobal, planeAxis, pathToPlane, constantAxis, planeSlab, inPlaneAxes, AXIS_INDEX, outlineSkipReason, taskBounds, countLabels,
  isClosedKind, minVertices, endsAtStart, simplifyClosed, listLabel, shapeId, roundVertices, simplifyOpen, draftKey, shapeMeta, shapeFromMeta, axisIndices, outlinePoints,
  inSlab, displayToViewport, shapeGlobal, globalToPlane, nearestVertex, nearestEdge, pointInPolygon, polygonArea, holdsVoxelCentre, applyShapeOp, sanitizeLabel, shapeColor, shapeName, shapeNumber, shapeCentre, besideVolume, isBesideRole, planeOfCut, onCut, placesOf, verticesOf, tiltedBox, readPlane, factorAt, rescaleLabels, countTilted, mergedSets, MERGED, NEW, peopleNames, personSet, fitRuns, freeRuns, boxOfRuns, StoredChunks, tooMuch, cellsName, CELL_CHUNKS, MAX_CELL_BYTES } from './trace.js';
import { ShapeNumbers, labelKey } from './labels.js';
import { placeTags } from './tags.js';
import { madeOn as replacedBy } from './zarr.js';
import { runOf, runProvenance } from './proposals.js';
import { COMMENT_LIMITS, act, alsoAway, awayKinds, awayText, bothAway, commentsText, countComments, fileHere, joinAll, limitFile, NO_NAME, noneAway, NONE_AWAY, notBackText, readRecords, readTalk, recordsForView, rename, stillAway, takeIn, withMissing, withRecordsIn } from './comments.js';
import { contentChange, levelFactor, xPerPixel } from './core.js';
import { edited as historyEdit, isHistory, joinCopies, joinGone, madeOf, sameShapes, shapeKey, withTalk } from './comments.js';   // the history of a shape (#451), and its copies (#469)
import { PROJECT_LIMITS, checkLabelFile, checkLabelFileSize, shownText } from './project.js';   // the caps every label and project file reader shares

// semantic tasks of the label schema and the classes each one allows (allineate.labels TASKS); instance tasks are not traced here
export const TRACE_TASKS = { tissue: [4, 1, 254, 255], regions: [5, 6, 1, 254, 255], layers: [7, 8, 9, 10, 11, 12, 6, 1, 254, 255] };
export const CLASS_NAMES = { 1: 'background', 4: 'tissue', 5: 'cortex', 6: 'white_matter', 7: 'layer_1', 8: 'layer_2', 9: 'layer_3', 10: 'layer_4', 11: 'layer_5', 12: 'layer_6', 254: 'unknown', 255: 'ignore' };
const COLORS = { 1: '#7f7f7f', 4: '#5ac878', 5: '#ffa028', 6: '#3c8cff', 7: '#fde725', 8: '#aadc32', 9: '#5ec962', 10: '#21918c', 11: '#3b528b', 12: '#6e2896', 254: '#c8c8c8', 255: '#ff3c3c' };
const OUTLINES = 'trace outlines', SIDE = `${OUTLINES}: `;   // SIDE + role: the outlines on an image that stands beside the first one (#461)
const MAX_BOX = 16e6, MAX_CUT_BOX = 32e6;                                                            // voxels in one stroke's bounding box
const COARSE = 8;                                                                // image planes in one label plane, from which the page warns
const MAX_VERTICES = PROJECT_LIMITS.outlinePoints;                             // vertices in one outline (drawn, linked or loaded): 10,000
const LINK_MAX_OUTLINES = 500, LINK_MAX_VOXELS = 64e6, LINK_MAX_BOXES = 192 * 2 ** 20;   // a shared link's rebuild: outlines, their bounding boxes in total, and apart from them the boxes on tilted planes (SPLIT_BOXES in ng_prelude.py)
// A shape's outline is shown only on its own plane (issues #146, #145). Neuroglancer draws an annotation on every cross-section
// within its depth range (crossSectionDepth, by default 10 screen pixels deep: tens of planes at the zoom a shape is drawn at), so
// each outline carries its axis (index among the outline layer's own dimensions, found by name: axisIndices), the centre of its
// label voxel along that axis and the voxel's half-thickness (planeSlab), and the shader keeps it only
//   - on a panel that looks along that axis, while the view's position is inside [plane - half, plane + half), as the label voxel
//     itself (inSlab): the planes where its fill shows;
//   - in the 3-D view.
// An axis that is not displayed (z of sections shown one at a time) has no direction on screen, its column of uSubspaceMatrix is zero, and
// the one panel looks along it: only the plane decides there (#280).
// It is hidden on every other panel: the two orthogonal ones (which would show it edge-on, as a line) and oblique ones (the rule
// for oblique panels: hide). The layer's dimensions keep their order when the global dimension order changes (its source maps
// them by name), and the layer is rebuilt in its own order (outlineDims), so the axis index stays right. uModelClipBounds (the
// view's position in the layer's coordinates), uModelViewProjection and uSubspaceMatrix are the annotation shaders' own uniforms
// in the pinned Neuroglancer (src/annotation/type_handler.ts); tests/browser/trace_plane_test.mjs and shapes_test.mjs check the result.
// Annotations without these properties (drawn with Neuroglancer's own tools) keep the default trace_half 0 and Neuroglancer's
// depth range.
// The regions list (issue #149) adds each outline's color (trace_color) and whether it is hidden in this view (trace_hidden).
// An outline has the color its shape was given, else that of its class, as the fill and the class list show it; dark class colors
// are drawn lighter, to be seen on a dark image. OUTLINE_COLOR is for outlines drawn with Neuroglancer's own tool.
const OUTLINE_COLOR = '#ffe14d';
const lighter = (hex) => {
  let c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const bright = () => c.map((v) => (v / 255) ** 2.2).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  while (bright() < 0.2) c = c.map((v) => v + (255 - v) * 0.1);
  return '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
};
const LINE_COLORS = { ...Object.fromEntries(Object.entries(COLORS).map(([c, hex]) => [c, lighter(hex)])), 254: '#949494' };   // unknown: a gray that shows on black and on white
const CUT_COLOR = '#ff3c3c';                                                      // a cut-out: its line while it is drawn, and while no fill is shown
export const outlineColor = (s) => s.color || LINE_COLORS[s.cls] || OUTLINE_COLOR;
const OUTLINE_PROPS = [{ id: 'trace_axis', type: 'float32', default: -1 }, { id: 'trace_plane', type: 'float32', default: 0 }, { id: 'trace_half', type: 'float32', default: 0 },
  { id: 'trace_color', type: 'rgb', default: OUTLINE_COLOR }, { id: 'trace_hidden', type: 'float32', default: 0 }];
const PROP_DEFAULTS = OUTLINE_PROPS.map((p) => p.default);
const LINE_SHADER = `void main() {
  if (prop_trace_hidden() > 0.5) discard;
  setColor(prop_trace_color()); setLineWidth(1.5); setEndpointMarkerSize(0.0); setEndpointMarkerBorderWidth(0.0);
  int a = int(prop_trace_axis());
  if (!PROJECTION_VIEW && a >= 0 && prop_trace_half() > 0.0) {
    vec3 n = vec3(uModelViewProjection[0][2], uModelViewProjection[1][2], uModelViewProjection[2][2]);
    float na = dot(n, uSubspaceMatrix[a]);
    if (dot(uSubspaceMatrix[a], uSubspaceMatrix[a]) > 0.0 && na * na < 0.98 * dot(n, n)) discard;
    float d = uModelClipBounds[a] - prop_trace_plane();
    if (d < -prop_trace_half() || d >= prop_trace_half()) discard;
  }
}`;

// linkGate(P, { outlines, voxels }, id): asked before a link's outlines are redrawn (issue #69); throws (a 403) while the person has not
// agreed, i.e. beyond the automatic budget of the hook's RunBudget. Drawing loads Python (Pyodide) and fills on the main thread.
export function installTrace({ core, say, openSource, imageSource: firstImage, segUrl, segSource, pyCall, here, fillAlpha, setFillAlpha = () => {}, linkGate = () => {}, imageOnScreen = async () => null, placesOnScreen = () => null, placesFailed = () => '', unreadable = () => null, noStain = () => false, imageIn = () => null, shapesIn = () => true, sidesChanged = () => {}, traceLayers = () => [], volumeId = () => '', readable = async () => {} }) {
  let heard = () => {};                                                          // the page listens: shapes, the choice or the message changed
  const setLayerList = (mutate) => core.setLayers(mutate);                       // only the layer list: view, layout, display dimensions stay
  let store = new TraceStore(), cleared = 0;                                     // cleared: how often. A shape that was on its way then does not come any more (#424)
  const opt = { on: false, tool: 'freehand', task: 'regions', cls: 5, mode: 'add', fill: false, simplify: 0.5, smooth: 0, annotator: 'anonymous', label: null };   // simplify: in label voxels
  // label: what new shapes are labelled as (#148): an ontology term or free text picked in the shell (sanitized; its class is
  // the class selected); null: the selected class's item of the label set's list
  let doc = Math.random().toString(36).slice(2, 10), grid = null, drawing = null, rebuilding = null, last = null, lastTry = null, rebuildLog = [], status = 'trace: off', linkNote = '';
  const nonce = Math.random().toString(36).slice(2, 6);                          // layer URL revisions differ between page sessions (a link's rev is not ours)
  const bases = new Map(); let nextBase = 1;                                     // loaded label documents (their text), by id; re-export starts from them
  const sets = new Map(), listOf = (set) => sets.get(set) || set.split('__')[0]; let merged = mergedSets(sets), known = new Map();   // known: names of the people of a merged file -> their ids; sets: label sets of a loaded file -> the list of each, and whose they are: a merged file has one for each person, regions__alice (#453)
  const pinned = new Set();                                                      // outline annotations of a link that are shown but not rebuilt (loaded from a file)
  // The outlines of a link, or of the view that a reload brought back, whose shapes are not in the list yet: annotation id -> { a, m }. They stay in the
  // view until they are, and whoever keeps the shapes meanwhile (a draft, the saved shapes) keeps them too, as saved ones (#568)
  const coming = new Map(), idOf = (x) => x.a.id.slice('trace-'.length); let comingAsks = false, comingOn = null;   // comingAsks: the person has to allow that they are drawn; comingOn: the image they are on, when known
  /** until all of them are drawn, and those that the redraw did not begin with yet (wake), or have to wait for the person, or failed, or `limit` ms went */
  const redrawn = async (limit = 20000) => { for (const from = Date.now(); (await wake(), coming.size || toDraw().length) && !comingAsks && tries < MAX_REBUILD_TRIES && Date.now() - from < limit;) await new Promise((r) => setTimeout(r, 100)); };
  const without = new Set();                                                     // the ids of shapes still to come, or whose outlines are in the view, that the last Save was made without: that file does not have them
  const hidden = new Set(); let hideRev = 0;                                     // shapes hidden in this view (list of annotations, #149): outline and fill; not in exports or links, kept in project files (#253)
  // comments on shapes (#462): the records written here, and those of each shape as its file has them (a shape whose list is another one now is
  // written into the file again). A shape's list is never changed in place, so what is counted from it is kept
  // After a reload (#506) the page around has the comments of the link's shapes, which no outline carries. left: those whose shape is not there yet; away: what the saved file has and
  // this page does not (Away of comments.ts); loose: the saved form of a shape whose comment was deleted, and no file has that yet
  const back = (() => { try { const f = window.parent !== window && window.parent.__talkAgain; return f ? readTalk(f()) : null; } catch (e) { return null; } })(), left = new Map(back ? back.of : []), loose = new WeakSet();   // another origin above: none
  let away = back ? back.away : null, missed = 0, renew = 0, seenAway = {}, asked = !(back && back.asset);
  /** labels made on the image `asset` hold on `now`: the same one, or strips that the archive stored anew under other ids since (#242) */
  const madeOn = (asset, now) => { const m = asset && now && replacedBy(asset, now); return !!m && !m.filled.length; };
  /** strips that lie elsewhere since the labels or the unsaved work here was made: [id, um] (zarr.js, madeOn). The page says so while they are here */
  let shifted = [];
  const movedSince = (asset, now) => ((asset && replacedBy(asset, now)) || { moved: [] }).moved;
  /** the image layer of the image `asset`, and that image as the page reads it; null when no layer on screen has it */
  const layerOf = (asset, j = core.state()) => {
    for (const l of j.layers || []) if (l && l.type === 'image') { try { const src = firstImage({ ...j, layers: [l] }); if (madeOn(asset, src.ids.join('+'))) return { name: l.name, src }; } catch (e) { /* not a volume that this page reads */ } }
    return null;
  };
  /** the images on screen or in hidden layers, by name */
  const imageSources = () => (core.state().layers || []).flatMap((l) => { try { return l && l.type === 'image' ? [firstImage({ ...core.state(), layers: [l] })] : []; } catch (e) { return []; } });
  /** reads what the files of these images say of themselves: also which strips were stored anew */
  const readImages = () => Promise.all(imageSources().map((src) => openSource(src).catch(() => {})));
  // The image of the shapes (#521). It is that of the shapes here, of their undo steps, and of those last saved; after a reload, that of what is still to
  // come (kept). So another stain on top in the list of layers changes nothing. Without any of these, null: a new shape goes to the first image layer
  let kept = back && back.held ? back.asset : null;
  const usedImage = () => {
    if (grid && (!idle() || [...saved.edits].some((e) => !onOf(e)))) { kept = null; return grid.asset; }
    return kept || (back && (own.size || left.size || away) ? back.asset : null);
  };
  const imageSource = (j, asset = usedImage()) => { const o = asset && layerOf(asset, j); return o ? o.src : firstImage(j); };
  const imageIds = () => { try { return imageSource(core.state()).ids.join('+'); } catch (e) { return null; } };   // null: there is none yet
  // own: the shapes drawn here, as last saved, that the reload is to bring back from the view (#531). One that is not here waits while its layer waits
  // for the person's approval (comingAsks) and the view still has its outline. It is missing once nothing brings it: no outline, or the redraw gave up.
  // One removed here is not missing. While the redraw runs, its end says
  const own = new Set(back ? back.own || [] : []), notHere = (ids) => { const here = new Set([...store.shapes.map((q) => q.id), ...store.edits.map((e) => e.removed)]); return ids.filter((id) => !here.has(id)); };
  /** the shapes whose outline is in the view: a redraw brings them, also when their layer is hidden or gone (#580). Not those that it leaves as outlines */
  const inView = () => new Set(linkItems({ any: true }).items.filter((x) => !pinned.has(x.a.id) && !foreign.has(x.m.doc)).map(idOf));
  /** own shapes that are not here (off): those that wait for the approval, and those that nothing brings (late) */
  function ownNow() {
    const off = own.size && asked ? notHere([...own]) : [], look = off.length && !redrawing && tries < MAX_REBUILD_TRIES ? inView() : null;
    const comes = (id) => !!look && look.has(id) && (coming.has('trace-' + id) || !store.edits.length);   // begin() redraws only into no shapes, or what is to come
    return { off, waits: comingAsks ? off.filter(comes) : [], late: redrawing ? [] : off.filter((id) => !comes(id)) };
  }
  /** what is away now. Not of another image that the person chose while the page started, and not what a file brought back; it comes again with Undo.
   *  The shapes of a file are here when they are in the list or were removed here (#254), as are their comments, and its labels when that file is open */
  function awayNow() {
    if (!asked) { const id = imageIds(); if (id) { asked = true; if (!madeOn(back.asset, id)) { left.clear(); away = null; own.clear(); kept = null; } } }
    const { waits, late } = ownNow(), key = `${late.join(' ')} ${waits.length}`;
    if (!away && !late.length && !waits.length) return null; if (seenAway.of !== away || seenAway.store !== store || seenAway.rev !== store.rev || seenAway.key !== key) {
      const removed = store.edits.filter((e) => e.removed).map((e) => e.removed), lists = [...store.shapes.map(recordsOf), ...removed.map((id) => fromFile.get(id) || NO_RECORDS)];
      const file = away && fileHere(stillAway(away, lists), [...store.shapes.map((q) => q.id), ...removed], store.edits.filter((e) => e.loaded).map(fileOf));
      seenAway = { of: away, store, rev: store.rev, key, now: waits.length ? { ...NONE_AWAY, ...withMissing(file, late), waiting: waits.length } : withMissing(file, late) };
    }
    return seenAway.now;
  }
  /** `a` with the own shapes that are not here, and their comments: for the unsaved work that the browser keeps, which has them no more (#496). It has
   *  those that are still to come (coming), so they are not in it, unless `all` */
  function ownAway(a, all = false) { const off = notHere([...own]).filter((id) => all || !coming.has('trace-' + id)), o = new Set(off); return [...left].filter(([id]) => o.has(id)).reduce((x, [, l]) => alsoAway(x, l), withMissing(a, off)); }
  /** what a file made now would not have: what is away, the comments of shapes that are not here, and own shapes that are not here. Those
   *  that wait, and their comments, are said as waiting. The shapes of a link are not in it: it has no saved file (notListed) */
  function awayAll() {
    const now = awayNow(), { off, waits } = ownNow(), w = new Set(waits), o = off.filter((id) => !w.has(id)), not = new Set(o);   // not those that are here, or no longer saved
    const a = [...left].filter(([id]) => not.has(id)).reduce((x, [, l]) => alsoAway(x, l), withMissing(now && { ...now, waiting: 0 }, o)); return waits.length ? { ...NONE_AWAY, ...a, waiting: waits.length } : a;
  }
  const mine = new Set(back ? back.mine : []), fromFile = new Map(), talks = new WeakMap(), NO_RECORDS = [];
  // the history of a shape (#451): `freshEdits`, the records of edits written here since the page opened (one kind of edit by one person is one
  // record). The records of the shapes that a file no longer has (its own `records`, label schema 1.5.0) stay in it: the export keeps them
  const freshEdits = new Set();
  const recordsOf = (s) => s.records || NO_RECORDS, talkOf = (s) => { const l = recordsOf(s); if (!l.length) return null; if (!talks.has(l)) talks.set(l, countComments(l)); return talks.get(l); };
  const withRecords = (s, records) => { const shape = { ...s }; if (records.length) shape.records = records; else delete shape.records; return shape; };
  // copies of one shape in a merged file (#469: the same id before the merge, author and time it was drawn): one thread. A comment goes to all
  // copies at once, and each keeps its own history. Copies that together would have more comments than a shape can have stay apart. The
  // joined lists are kept until the shapes change
  let twins = null;
  const twinsNow = () => {
    if (twins && twins.store === store && twins.rev === store.rev) return twins;
    const all = store.shapes.filter((x) => x.same), of = sameShapes(all), shape = new Map(all.map((x) => [x.id, x])), joined = new Map();
    for (const ids of new Set(of.values())) { const got = joinCopies(ids.map((id) => recordsOf(shape.get(id)))); if (got) ids.forEach((id, i) => joined.set(id, got.lists[i])); }
    return (twins = { store, rev: store.rev, of, shape, joined });
  };
  const copiesOf = (s) => { if (!s.same) return null; const t = twinsNow(); return t.joined.has(s.id) ? t.of.get(s.id).map((id) => t.shape.get(id)) : null; };
  const allRecordsOf = (s) => (s.same && twinsNow().joined.get(s.id)) || recordsOf(s);
  const className = (c) => CLASS_NAMES[c] || String(c);
  const isClass = (c) => c in CLASS_NAMES;
  const labelFor = (spec) => (opt.label && opt.label.source !== 'list' ? { ...opt.label, class: spec.cls } : listLabel(spec.task, spec.cls, className(spec.cls)));
  // Two texts for one message: `t` for the log (status), with counts and levels, and `plain` for the person, shown on the image (told). kind:
  // 'hint' stays while a shape is drawn, 'error' longer than the rest
  let told = { n: 0, text: '', kind: '', id: '' };
  const sentence = (t) => { const x = t.replace(/^trace( error)?: /, ''); return x.charAt(0).toUpperCase() + x.slice(1) + (/[.!?)]$/.test(x) ? '' : '.'); };
  const note = (t, plain = sentence(t), kind = '', id = '') => { status = t; say(t); told = { n: told.n + 1, text: plain, kind, id }; heard(); };
  // one label has one color: the one that its shapes were given (null: the color of the class)
  const colorOfLabel = (l, but = null) => {
    const k = labelKey(l), same = store.shapes.filter((s) => s.id !== but && labelKey(s.label) === k), given = same.find((s) => s.color); if (given) return given.color;
    return l.source !== 'list' && same[0] && same[0].cls !== l.class ? outlineColor(same[0]) : null;   // an own label in a second label set, with another class there: it keeps its color
  };
  const named = (l) => (l.source === 'list' ? l.text.replace(/_/g, ' ') : l.text);
  /** the points of a drawing, as addShape takes them: on a picture beside the stains, in its pixels */
  const pointsOf = (d) => { const b = d.on && besides.get(d.on), g = dimIdx(); if (!b) return [d.pts, {}]; fitLevel(b, d); const c = cutAt(b, d.pts[0][g.z]); return [d.pts.map((p) => { const [y, x] = fromView(b, p[g.x], p[g.y], c); return [0.5, y + 0.5, x + 0.5]; }), { on: d.on, idx: { z: 0, y: 1, x: 2 }, ...c }]; };
  const NOTHING_THERE = (why) => `nothing can be drawn on this plane, because its image is not there: ${why}`;

  // ---- other images that stand beside the first one (#461): each has a label document of its own, on its own grid (its level 0). Their shapes are
  // in the same store, so Undo goes through all images in the order of the work. A shape says its image by `on` (none: the first image); voxels of
  // a file that no shape holds, and the marks of removed shapes, say it themselves. asset -> { role, asset, volume (as a document has it), and the grid }
  const besides = new Map(), onOf = (e) => (e.shape ? e.shape.on : e.on) || null, editsOn = (on = null, list = store.edits) => (besides.size ? list.filter((e) => onOf(e) === on) : on ? [] : list);
  // a shape of a file can lie on a straight plane of a picture that the views cut at an angle: it is in the voxels of the picture, and no view shows it
  const gridOf = (s) => { const b = s.on ? besides.get(s.on) : grid; return s.on && b.cut && !s.plane ? { ...b, cut: false, vs: b.volume.voxel_size_um } : b; };
  const besideGrid = (role, asset, volume, place = null) => ({ role, asset, volume, place, level: volume.level || 0, f: 1, shape: [...volume.shape], ...(role === 'mri' ? { cut: true, off: [0, 0, 0], vs: [1, 1, 1] } : { off: volume.origin_um.map((o, a) => o / volume.voxel_size_um[a] - 0.5), vs: [...volume.voxel_size_um] }) });
  // place: { m: [[a, b, c], [d, e, f]], dims, from }: x and y of the view (in its voxels) = m * (column, row, 1), with (0.5, 0.5) in the middle of the first
  // pixel, as Neuroglancer counts; from: what says so. standing: the picture is open in this page, so that it can be drawn on
  // cut: the picture has a depth of its own, and the views cut it at an angle (packages/annotate/src/tilted.ts). Then place is { cut, dims, from }: x, y and z of
  // the view = cut * (x, y, z in um of the picture, 1). A shape on it has its plane there, and its vertices are um along that plane: a grid of 1 um, whatever the voxels
  const cuts3 = new WeakMap(), lies = (b, s) => { if (!b.cut) return b.place; const had = cuts3.get(s.plane); if (had && had.cut === b.place.cut) return had.at; const at = onCut(b.place.cut, s.plane, b.volume.voxel_size_um); cuts3.set(s.plane, { cut: b.place.cut, at }); return at; };
  const depth = () => core.position()[dimIdx().z], cutAt = (b, z = depth()) => (b.cut ? { plane: planeOfCut(b.place.cut, z) } : {});
  /** how deep the middle of a shape on such a picture lies in the view, and whether plane z of the view still passes through the voxels of its plane */
  const deepOf = (b, s) => { const { u, v } = boxOf([s.vertices]); return lies(b, s).z([(u[0] + u[1]) / 2, (v[0] + v[1]) / 2]); }, near = (b, s, z = depth()) => !b.cut || (!!s.plane && !!b.place && Math.abs(z - deepOf(b, s)) <= lies(b, s).half);
  const onIt = (b, [y, x], of) => { const [r, s] = lies(b, of).m, [p, q] = [x + 0.5, y + 0.5]; return [r[0] * p + r[1] * q + r[2], s[0] * p + s[1] * q + s[2]]; };   // the middle of a pixel -> x, y of the view
  const fromView = (b, x, y, of) => { const [[a, c, e], [d, f, h]] = lies(b, of).m, k = a * f - c * d, [u, v] = [x - e, y - h]; return [(a * v - d * u) / k - 0.5, (f * u - c * v) / k - 0.5]; };
  /** the image beside the first one that a panel shows, when it can be drawn on */
  const sideOf = (panel) => { const id = panel && imageIn(panel.element), b = id && besides.get(id); return b && b.standing ? b : null; };
  /** the picture as the views name it: `mri`, `photo`, `image:BF` */
  const viewOf = (b) => b.view || b.role.replace(/^image-/, 'image:');
  let mriName = 'MRI';   // the reference cut in the plane of the image: the MRI of a slab, the template of a section
  let firstName = 'stain';   // the first image, in the words of the others: the images of a section have names (DF)
  const nameOfRole = (role) => (role === 'mri' ? mriName : role.replace(/^image-/, '')), whereOf = (s) => (s.on ? `on the ${nameOfRole(besides.get(s.on).role)}` : rangeOnly(s) ? `on planes ${s.axis} ${planesOf(s).join(' to ')}` : `on plane ${s.axis} ${planeOf(s)}`);
  /** how the picture was shown as a shape was drawn on it: a record only (nothing is worked out from it) */
  const shownAs = (b) => ({ beside: { asset: grid.asset, ...(b.cut ? { x_y_z_from_um: b.place ? b.place.cut : null } : { x_y_from_pixel: b.place ? b.place.m : null }), ...(b.place && b.place.from ? { from: b.place.from } : {}) } });

  // Another image of a section has levels too. Like the first image (ensureGrid), it takes the one that fits the zoom as a shape is drawn on it, and keeps
  // it while anything is on it or could come back by undo or redo. The voxels of its grid, and its place, are those of that level (b.z: its levels; b.m0:
  // the place for the pixels of level 0)
  const idleOn = (asset, drawn = null) => !editsOn(asset).length && !store.holds((e) => onOf(e) === asset) && !making.some((d) => d !== drawn && d.on === asset) && ![...coming.values()].some((x) => x.m.on === asset);
  const gridAt = (b, level) => {
    const z = b.z, l = Math.max(0, Math.min(z.top, level)), L = z.levels[l], f = levelFactor(z.levels, l), fa = (a) => (typeof f === 'number' ? f : f[a]);
    const g = { level: l, f, off: [0, 0, 0], shape: L.shape.slice(), sp0: z.levels[0].sp.slice(), vs: z.levels[0].sp.map((v, a) => v * fa(a)), asset: b.asset, z };
    const volume = { ...volumeDict(g), ...(b.volume.pixel_axes ? { pixel_axes: b.volume.pixel_axes } : {}) };
    if (!b.m0) return { level: l, shape: g.shape, vs: [...g.vs], volume };   // a picture of a link that does not stand here yet: its layer states its place
    // b.at, the fill's transform, stays: the fill states the voxel size of its level itself (segMeta, ng-hook.js), and Neuroglancer scales by it
    return { level: l, shape: g.shape, vs: [...g.vs], volume, place: { ...b.place, m: b.m0.map(([x, y, t]) => [x * fa(2), y * fa(1), t]) } };
  };
  const fitLevel = (b, drawn) => { if (!b.z || !idleOn(b.asset, drawn)) return; const l = levelAt(b.z); if (l !== b.level) Object.assign(b, gridAt(b, l)); };

  /** the first image has a grid too, once a shape is on another one: whoever keeps the labels needs it. The first shape on it still decides how fine it is (idle) */
  const firstGrid = async () => { if (!grid) { const src = imageSource(core.state()), g = await makeGrid(levelAt((await openSource(src)).z), src); if (!grid) grid = g; } };

  // ---- the label grid: one pyramid level of the image volume, fixed by the first stroke (or a loaded document)
  const names = () => core.dimensionNames();
  // the global x / y / z indices; while the layer list is being rebuilt the coordinate space is briefly empty, so keep the last full set
  let dimsSeen = null;
  const dimIdx = () => { const n = names(), d = { x: n.indexOf('x'), y: n.indexOf('y'), z: n.indexOf('z') }; if (d.x >= 0 && d.y >= 0 && d.z >= 0) dimsSeen = d; return dimsSeen || d; };
  async function makeGrid(level, srcSpec) {
    const s = await openSource(srcSpec), L0 = s.z.levels[0], l = Math.max(0, Math.min(s.z.top, level)), L = s.z.levels[l], f = levelFactor(s.z.levels, l), fa = (a) => (typeof f === 'number' ? f : f[a]);
    return { level: l, f, src: srcSpec, off: s.off.slice(), shape: L.shape.slice(), sp0: L0.sp.slice(), vs: L0.sp.map((v, a) => v * fa(a)), asset: srcSpec.ids.join('+'), z: s.z };
  }
  /** the level the first shape takes at this zoom: about one voxel per screen pixel, as ng.read() picks */
  function levelAt(z, j = core.state()) { const um = (z.file ? xPerPixel(j) : j.crossSectionScale || 1) * umPerUnit(j); let lv = 0; for (let l = 0; l <= z.top; l++) if (z.levels[l].sp[2] <= um) lv = l; return lv; }
  const umPerUnit = ({ dimensions: d = {} }) => (d.x && d.x[1] === '' ? 1 : ((d.x && d.x[0]) || 1e-6) * 1e6);   // an axis without a unit counts pixels
  /** How many image planes one label plane takes in along `axis`, in the grid in use or in the one the first shape would fix at this zoom (fixed:
   *  false); um: their depth, null without a known size; scale: the widest zoom at which a first shape gets label planes of fewer than COARSE. */
  async function thickness(axis = 'z') {
    const j = core.state(), src = imageSource(j), g = grid && !unused() ? grid : null, z = g ? g.z : (await openSource(src)).z, at = (l) => Math.max(1, Math.round(factorAt(levelFactor(z.levels, l), axis)));   // the levels of an OME-Zarr can be 7.998 planes thick
    const planes = at(g ? g.level : levelAt(z, j)), ai = AXIS_INDEX[axis]; let fine = 0; for (let l = 0; l <= z.top; l++) if (at(l) < COARSE) fine = l;
    return { planes, coarse: planes >= COARSE && at(fine) < COARSE, um: z.file && z.file.voxel[ai] === null ? null : planes * z.levels[0].sp[ai], fixed: !!g, shapes: editsOn().length, history: store.canUndo, scale: z.levels[fine].sp[2] * 1.05 / umPerUnit(j) / (z.file ? xPerPixel(j, 1) : 1) };
  }
  // The grid can be picked again while nothing is drawn in it and no undo step needs it: after the first shape was undone, say. The new one
  // (next) comes into use with the shape, not before: a stroke that is not kept leaves the shapes that redo would bring back.
  let adding = 0, next = null; const idle = () => !editsOn().length && (besides.size ? !store.holds((e) => !onOf(e)) : !store.canUndo), unused = () => idle() && !adding;
  async function ensureGrid(redraw = false) {
    const j = core.state(), src = imageSource(j);
    if (next && !redraw) return next;
    if (grid && !redraw && adding === 1 && idle()) { const s = await openSource(src), lv = levelAt(s.z, j); if (lv !== grid.level || grid.asset !== src.ids.join('+')) return (next = await makeGrid(lv, src)); }
    if (grid) { if (grid.asset !== src.ids.join('+')) throw new Error('these labels belong to another volume: clear them (or reload the page) first'); return grid; }
    const s = await openSource(src); grid = await makeGrid(levelAt(s.z, j), src); return grid;
  }
  // Planes are named as the plane navigator counts them: planes of the image. A label plane can take in several of them (planesOf); a shape
  // drawn here is called by the one it was drawn on, any other by those that it fills (rangeOnly). Files and links keep the index in the label grid.
  const drawnOn = new Map();
  const slabOf = (s) => { const g = gridOf(s); return planeSlab(s.index, g.off[AXIS_INDEX[s.axis]], factorAt(g.f, s.axis)); };
  /** the area inside a closed outline (mm² or px²), or the length of a line (mm or px), worked out once for each shape */
  const sizes = new WeakMap();
  function sizeOf(s) {
    if (!grid) return {}; const had = sizes.get(s); if (had) return had;
    const g = gridOf(s), ab = inPlaneAxes(s.axis).map((x) => g.vs[AXIS_INDEX[x]]), px = (s.on ? g.volume.pixel_axes || [] : pixelAxes(g)).some((x) => inPlaneAxes(s.axis).includes(x)), v = s.vertices, k = px ? 1 : 1000;
    const r = { unit: px ? 'px' : 'mm', ...(s.closed ? { area: (Math.abs(polygonArea(v)) * ab[0] * ab[1]) / k ** 2 } : { length: v.slice(1).reduce((n, p, i) => n + Math.hypot((p[0] - v[i][0]) * ab[0], (p[1] - v[i][1]) * ab[1]), 0) / k }) };
    sizes.set(s, r); return r;
  }
  const planeOf = (s) => drawnOn.get(s.id) ?? Math.floor(slabOf(s).plane + 1e-6);
  const planesOf = (s) => { const { plane, half } = slabOf(s); return [Math.floor(plane - half + 1e-6), Math.ceil(plane + half - 1e-6) - 1]; }, rangeOnly = (s) => { if (drawnOn.has(s.id)) return false; const [a, b] = planesOf(s); return b > a; };

  // ---- Python
  const pyFill = (vertices, shape, spacing, simplifyUm, smooth) => pyCall((py) => {
    const fn = py.pyimport('ng').trace.fill_js, t = fn(JSON.stringify({ vertices, shape, spacing, simplify_um: simplifyUm, smooth }));
    try { const meta = JSON.parse(t.get(0)), m = t.get(1), b = m.getBuffer('u8'); const mask = b.data.slice(); b.release(); m.destroy(); return { ...meta, mask }; }
    finally { t.destroy(); fn.destroy(); }
  });
  /** the voxels of a filled outline on a tilted plane, by the rule of the label documents (allineate.labels) */
  const pyFillCut = (vertices, plane, volume, simplifyUm, smooth) => pyCall(async (py) => {
    await withLabels(py); const fn = py.pyimport('ng').trace.fill_tilted_js, t = fn(JSON.stringify({ vertices, plane, volume, simplify_um: simplifyUm, smooth }));
    try { const meta = JSON.parse(t.get(0)), m = t.get(1), b = m.getBuffer('u8'); const mask = b.data.slice(); b.release(); m.destroy(); return { ...meta, mask }; }
    finally { t.destroy(); fn.destroy(); }
  });
  /** the size of a voxel in the units of the vertices: how far Simplify may go is counted in voxels */
  const grain = (g) => (g.cut ? Math.min(...g.volume.voxel_size_um) : 1);
  let labelsLoaded = false;
  async function withLabels(py) {                                                // allineate.labels (the #10 schema library) into Pyodide's file system
    if (labelsLoaded) return; const txt = await (await fetch(new URL('py/allineate/labels.py', here).href)).text();
    const D = '/opt/allineate';                                                  // a directory of Pyodide's in-memory file system
    py.FS.mkdirTree(D + '/allineate'); py.FS.writeFile(D + '/allineate/__init__.py', ''); py.FS.writeFile(D + '/allineate/labels.py', txt);
    py.runPython(`import sys, importlib\nif '${D}' not in sys.path: sys.path.insert(0, '${D}')\nimportlib.invalidate_caches()`); labelsLoaded = true;
  }

  // ---- layers: painted volume per task + outlines
  const keysOf = () => { const d = core.state().dimensions || {}; return { d, keys: Object.keys(d) }; };
  const outlineLayer = () => (core.state().layers || []).find((l) => l.name === OUTLINES);
  // the outline layer's own dimensions (names, in order, with their scales): kept from the existing layer, so its points and the
  // shader's axis index follow each axis by name whatever the global dimension order is now; a new layer takes the global order
  function outlineDims(layer = outlineLayer()) {
    const od = layer && layer.source && typeof layer.source === 'object' && layer.source.transform && layer.source.transform.outputDimensions;
    if (od && axisIndices(Object.keys(od))) return od;
    const { d, keys } = keysOf(); return Object.fromEntries(keys.map((k) => [k, d[k]]));
  }
  let fillShown = true;                                                          // the fill as the Display panel shows it: a view, no shape changes
  /** a cut-out while no fill is shown: the hole it leaves cannot be seen then, so its outline says it */
  const cuts = (s) => !!s.fill && s.mode === 'subtract', cutShown = (s) => !fillShown && cuts(s);
  function outlineAnnotation(e, names) {
    const s = e.shape, g = grid, gn = core.dimensionNames(), pos = core.position();
    const pts = outlinePoints(s, names, g.off, g.f, (k) => pos[gn.indexOf(k)] || 0);
    const slab = planeSlab(s.index, g.off[AXIS_INDEX[s.axis]], factorAt(g.f, s.axis));
    const m = { trace: 1, doc, level: g.level, task: e.task, ...shapeMeta(s), ...(e.loaded ? { loaded: 1 } : {}), ...(s.params && s.params.custom_fill ? { custom_fill: 1 } : {}) };
    return { type: 'polyline', id: 'trace-' + s.id, points: pts, description: JSON.stringify(m), props: [names.indexOf(s.axis), slab.plane, slab.half, cutShown(s) ? CUT_COLOR : outlineColor(s), hidden.has(s.id) ? 1 : 0] };
  }
  /** the outlines on images beside the first one, one layer for each role. Their points are pixels of the picture, and its place is the transform of the
   *  layer. The layer is hidden: the views draw it over the picture (sideLayers). `image`: the first outline of each picture says what the picture is */
  function sideOutlines(cur) {
    const out = [];
    for (const role of new Set([...[...besides.values()].map((b) => b.role), ...cur.filter((l) => l.name.startsWith(SIDE)).map((l) => l.name.slice(SIDE.length))])) {
      const old = cur.find((l) => l.name === SIDE + role), mine = [...besides.values()].filter((b) => b.role === role), said = new Set(), here = mine.find((b) => b.standing) || mine.find((b) => b.place);
      const kept = [...((old && old.annotations) || []).filter((a) => !/^trace-/.test(a.id || '') || pinned.has(a.id)), ...[...coming.values()].filter((x) => x.role === role).map((x) => x.a)];
      const list = [...kept, ...mine.flatMap((b) => editsOn(b.asset).filter(drawable).map((e) => sideAnnotation(e, b)))].map((a) => {
        let m; try { m = JSON.parse(a.description || ''); } catch (x) { return a; } const b = besides.get(m.on); if (!b || said.has(m.on)) return a;
        said.add(m.on); return { ...a, description: JSON.stringify({ ...m, image: { role, volume: b.volume } }) };
      });
      const transform = here && here.place ? sideTransform(here) : old && old.source && old.source.transform; if (!list.length || !transform) continue;
      out.push({ type: 'annotation', name: SIDE + role, visible: false, annotationColor: '#ffe14d', shader: LINE_SHADER, annotationProperties: OUTLINE_PROPS, source: { url: 'local://annotations', transform }, annotations: list });
    }
    return out;
  }
  const sideTransform = (b) => { const d = b.place.dims, px = [1e-6, 'm']; if (b.cut) return { outputDimensions: d, inputDimensions: { x: px, y: px, z: px }, matrix: b.place.cut.map((r, i) => { const k = d['xyz'[i]][0] * 1e6; return [r[0] * k, r[1] * k, r[2] * k, r[3]]; }) }; return { outputDimensions: d, inputDimensions: { x: px, y: px }, matrix: b.place.m.map(([p, q, t], i) => { const k = 'xy'[i]; return [p * d[k][0] * 1e6, q * d[k][0] * 1e6, t]; }) }; };
  // Neuroglancer draws a line at its depth, and without a z it would be at 0: far from the plane on screen, where nothing of it is seen. A picture holds for all
  // planes, so in the views its outlines have a z, which goes along with the plane (followPlane), in the live layer: its source stays the same
  const ON_VIEW = 'view: shapes on ';
  const viewTransform = (b) => { if (b.cut) { const d = b.at.outputDimensions; return { outputDimensions: d, inputDimensions: d, matrix: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]] }; } const { outputDimensions: o, inputDimensions: i, matrix: [x, y] } = sideTransform(b), z = b.at.outputDimensions.z; return { outputDimensions: { ...o, z }, inputDimensions: { ...i, z }, matrix: [[x[0], x[1], 0, x[2]], [y[0], y[1], 0, y[2]], [0, 0, 1, 0]] }; };
  /** the shapes that the plane on screen meets, on pictures with a depth of their own: only these are drawn (sideLayers) */
  let wasNear = ''; const nearNow = (at) => [...besides.values()].filter((b) => b.cut && b.standing).flatMap((b) => editsOn(b.asset).filter((e) => drawable(e) && near(b, e.shape, at)).map((e) => e.shape.id)).join();
  /** the outlines on pictures go to the plane on screen; false: one of them is not loaded yet */
  function followPlane() {
    const at = core.position()[core.dimensionNames().indexOf('z')]; if (!Number.isFinite(at)) return false; let all = true;
    { const now = nearNow(at); if (now !== wasNear) { wasNear = now; sidesChanged(); return false; } }   // other shapes of a picture with a depth are to be seen
    for (const m of core.viewer.layerManager.managedLayers) {
      if (!m.name.startsWith(ON_VIEW)) continue; const t = m.layer?.dataSources?.[0]?.loadState?.transform, v = t && t.value; if (!v || v.rank !== 3) { all = false; continue; }
      const k = v.rank * (v.rank + 1) + v.outputSpace.names.indexOf('z'); if (v.transform[k] !== at) { const transform = v.transform.slice(); transform[k] = at; t.value = { ...v, transform }; }
    }
    return all;
  }
  let goingToPlane = 0;
  const toPlaneSoon = () => { if (goingToPlane) return; let tries = 300; const go = () => { goingToPlane = 0; try { if (followPlane()) return; } catch (e) { /* the layers are being rebuilt */ } if (--tries) goingToPlane = requestAnimationFrame(go); }; goingToPlane = requestAnimationFrame(go); };
  let planeWatched = false;
  const watchPlane = () => { if (planeWatched) return; planeWatched = true; core.viewer.navigationState.position.changed.add(toPlaneSoon); core.viewer.layerManager.layersChanged.add(toPlaneSoon); };
  function sideAnnotation(e, b, names = ['x', 'y']) {
    const s = e.shape, m = { trace: 1, doc, on: b.asset, level: b.level, task: e.task, ...shapeMeta(s), ...(e.loaded ? { loaded: 1 } : {}) };
    const all = s.closed ? [...s.vertices, s.vertices[0]] : s.vertices;           // cut: in a link, places in the picture (um); in a view, where they are there
    return { type: 'polyline', id: 'trace-' + s.id, points: b.cut ? (names.length > 2 ? all.map((v) => [...onIt(b, v, s), 0]) : s.plane ? placesOf(s.plane, all) : all.map((v) => { const at = { [s.axis]: s.index }, { voxel_size_um: vs, origin_um: o } = b.volume; inPlaneAxes(s.axis).forEach((k, i) => { at[k] = v[i]; }); return ['x', 'y', 'z'].map((k) => o[AXIS_INDEX[k]] + at[k] * vs[AXIS_INDEX[k]]); })) : outlinePoints(s, ['x', 'y'], b.off, b.f, () => 0).map((p) => names.map((k, i) => p[i] ?? 0)), description: JSON.stringify(m), props: [-1, 0, 0, cutShown(s) ? CUT_COLOR : outlineColor(s), hidden.has(s.id) ? 1 : 0] };
  }
  const fillSource = (b, url) => (b.zarr ? segSource(url, [0, 0, 0], 0, { file: true }) : url);
  /** what a view draws over the picture `asset`: the fill of its shapes and their outlines; null: it cannot be drawn on. Only for the views (viewLayers of the
   *  viewer core), so no link or list has it */
  function sideLayers(asset) {
    const b = besides.get(asset); if (!b || !b.standing) return null; const edits = editsOn(asset), z = b.cut && depth(), drawn = edits.filter((e) => drawable(e) && (!b.cut || near(b, e.shape, z))), tasks = new Set(inSets(edits.filter((e) => e.data.length)).map((e) => e.task)), rev = `${nonce}${store.rev}.${hideRev}`;
    const line = drawn.length ? [{ type: 'annotation', name: ON_VIEW + b.role, annotationColor: '#ffe14d', shader: LINE_SHADER, annotationProperties: OUTLINE_PROPS, source: { url: 'local://annotations', transform: viewTransform(b) }, annotations: drawn.map((e) => sideAnnotation(e, b, ['x', 'y', 'z'])) }] : [];
    return [...[...tasks].filter((t) => TRACE_TASKS[listOf(t)] && !unseen(t, [])).map((t) => ({ type: 'segmentation', name: `view: fill on ${b.role}, ${t}`, source: { url: fillSource(b, segUrl({ kind: 'trace', task: t, doc, level: b.level, src: b.src }, rev)), transform: b.at }, selectedAlpha: fillAlpha(), notSelectedAlpha: 0,
      segmentColors: Object.fromEntries(TRACE_TASKS[listOf(t)].map((c) => [c, colorOfLabel(listLabel(listOf(t), c, className(c))) || COLORS[c]])) })), ...line];
  }
  const hasLoaded = () => editsOn().some((e) => e.loaded);
  /** the shape that an outline of the view describes, before it is redrawn */
  const shapeOf = (x) => x.s || (x.s = shapeFromMeta(x.m, className, (c) => c in CLASS_NAMES));
  // The number of a shape within its label ("Cortex 2", packages/annotate/src/numbers.ts): a shape that is made takes the next one and keeps it
  const numbers = new ShapeNumbers(), numbered = function* () { yield* store.shapes; yield* making; for (const x of coming.values()) yield shapeOf(x); };
  try { const f = window.parent !== window && window.parent.__numbersAgain; if (f) numbers.take(f()); } catch (e) { /* another origin above */ }   // the highest ones of the view that comes up
  const nextNumber = (label) => numbers.next(label, numbered()), numberAll = () => numbers.fill(store.shapes, [...making, ...[...coming.values()].map(shapeOf)]);   // all: those of an older file or link
  const heldByNone = (e) => !e.shape && !e.removed && !!e.data && (e.data.length > 0 || !!e.cells);   // voxels of a file that no shape holds, and nuclei (#681)
  // the file of a loaded edit, by its doc_id, which stays over a save; read from the file's text, so it comes along wherever that goes. One file is loaded at a time
  let idText = null, idSeen = '';
  const fileOf = (e) => {
    if (e.cells && !e.loaded) return e.cells.file || doc;                        // nuclei kept here: the file that they were saved in
    const t = bases.get(e.loaded); if (t !== idText) { idText = t; try { const d = JSON.parse(t), lab = d && d.schema === 'allineate.project' ? d.labels : d; idSeen = (lab && typeof lab.doc_id === 'string' && lab.doc_id) || ''; } catch (x) { idSeen = ''; } }
    return idSeen || String(e.loaded);
  };
  // What the last export or project file holds: the edits as they were then (stale: they were changed since in another way). Labels a link redrew and a file just
  // loaded count as saved (the link and the file have them). Asked before the view goes (shell.js, unsaved).
  const mark = () => ({ store, rev: store.rev, edits: new Set(store.edits) });
  let saved = mark();
  const drew = new WeakMap();                                                    // store -> how many of its changes are shapes that a link redrew: every other one is by the person (touched)
  // Shapes drawn to the end whose fill is being made (the first one loads Python): on the image and in the list already, and work that would
  // be lost. work: these, edits and a link's outlines, as promises; whoever writes the labels somewhere waits for them (settled).
  const making = [], work = new Set(), waits = new Set(); let refills = 0, redrawing = false;   // redrawing: the shapes of a link are not all there yet
  /** every wait that is going on hears what was not made: a shape, or a change of one */
  const failed = (what, why) => { for (const w of waits) w.push(`the last ${what} was not kept: ${why}`); };
  /** Clear: what is being made is gone at once, from the image and the list too. A save that waits for it hears so, a later one does not wait */
  function endWork() {
    redrawing = false; if (making.length) failed('shape', 'cleared'); if (refills) failed('change', 'cleared'); refills = 0; next = null; work.clear();
    for (const d of making.splice(0)) { clearTimeout(d.slow); d.ov.svg.remove(); }
  }
  const track = (p) => { work.add(p); const done = () => work.delete(p); p.then(done, done); return p; };
  /** Until every shape drawn so far is in the labels. Throws when one could not be filled, or is not within `limit` ms: then nothing is written. */
  async function settled(limit = 120000) {
    const end = Date.now() + limit, bad = []; waits.add(bad);
    try { while (work.size) {
      const left = end - Date.now(); if (left <= 0) throw new Error('the last shape is still being filled. Try again in a moment');
      let timer; await Promise.race([Promise.allSettled([...work]), new Promise((r) => { timer = setTimeout(r, left); })]); clearTimeout(timer);
    } } finally { waits.delete(bad); }
    if (bad.length) throw new Error(`${bad.join('; ')}. Do it again to go on without it`);
  }
  const isSaved = (e) => saved.edits.has(e);
  /** all that this module holds, with these shapes */
  const stateWith = (edits) => ({ level: grid.level, shape: [...grid.shape], vs: [...grid.vs], edits, saved: [...saved.edits], stale: !!saved.stale, bases: [...bases], hidden: [...hidden], drawnOn: [...drawnOn], numbers: numbers.most(edits.flatMap((e) => e.shape || []), true), beside: [...besides.values()].map(({ role, asset, volume, place }) => ({ role, asset, volume, place })), mine: [...mine], fromFile: [...fromFile], away: ownAway(away), lists: [...sets], accepted: [...merged.accepted], known: [...known],   // own shapes that are not here, nor still to come, stay missing (#531)
    ...(coming.size ? { coming: [...coming.values()].map((x) => ({ a: x.a, m: x.m, ...(x.role ? { role: x.role } : {}), records: left.get(idOf(x)) || NO_RECORDS })), axes: Object.keys(outlineDims()) } : {}) });
  const withComing = (a) => (coming.size ? { ...[...coming.values()].reduce((b, x) => alsoAway(b, left.get(idOf(x)) || NO_RECORDS), a || NONE_AWAY), shapes: [...new Set([...((a && a.shapes) || []), ...[...coming.values()].map(idOf)])] } : a);
  /** everything that was last saved, as an Away: what is missing when this image opens again and its shapes do not come back (#539) */
  function savedAway() {
    let a = withComing(ownAway(away) || NONE_AWAY); const shapes = new Set(a.shapes || []), labels = new Set(a.labels || []);
    for (const e of saved.edits) { if (e.shape) { shapes.add(e.shape.id); a = alsoAway(a, recordsOf(e.shape)); } else if (heldByNone(e)) labels.add(fileOf(e)); }
    return { ...a, ...(shapes.size ? { shapes: [...shapes] } : {}), ...(labels.size ? { labels: [...labels] } : {}) };
  }
  /** the comments on the shapes of a loaded file, once a newer file has them: the loaded one is kept with these, so that no text that was deleted stays (#492) */
  function fileNow() {
    const by = new Map(); for (const e of saved.edits) if (e.loaded && e.shape && recordsOf(e.shape) !== (fromFile.get(e.shape.id) || NO_RECORDS)) by.set(e.loaded, (by.get(e.loaded) || new Map()).set(e.shape.id, recordsOf(e.shape)));
    for (const e of saved.edits) if (e.removed && (fromFile.get(e.removed) || NO_RECORDS).length) by.set(e.loaded, (by.get(e.loaded) || new Map()).set(e.removed, NO_RECORDS));   // a shape that was removed (#254)
    for (const [b, of] of by) if (bases.has(b)) { bases.set(b, withRecordsIn(bases.get(b), of)); for (const [id, l] of of) fromFile.set(id, l); }
  }
  /** how many shapes were drawn, changed or deleted since the last save: the labels as they are, against those of the save (so undo and redo end at 0) */
  const changes = () => { const now = new Set(store.edits); return new Set([...store.edits.filter((e) => !isSaved(e)), ...[...saved.edits].filter((e) => !now.has(e))].map((e) => (e.shape ? e.shape.id : e.removed || e.id))).size; };   // a deleted loaded shape: its mark has its id
  /** null when nothing would be lost; count: shapes that differ from the last save; own: traced labels that are not saved, loaded: a file's labels are part of it, drawing: a shape is not finished */
  function unsaved() {
    const n = changes(), changed = n > 0 || !!saved.stale, gone = awayNow();
    return changed || drawing || making.length || refills || gone ? { own: store.edits.filter((e) => !e.loaded && !isSaved(e)).length + making.length, changed: changed || refills > 0, count: (changed ? Math.max(1, n) : 0) + making.length + (gone ? 1 : 0), away: !!gone,
      loaded: changed && hasLoaded(), drawing: !!drawing } : null;
  }
  const drawable = (e) => e.shape && e.shape.vertices.length >= minVertices(e.shape.kind);
  /** drawn here, or a loaded shape edited here, under no name */
  const unnamed = (e) => !!e.shape && !e.loaded && drawnOn.has(e.shape.id) && e.shape.author === 'anonymous';   // an edit of a loaded shape is a record (#451)
  const blank = (l) => rename(l, mine, NO_NAME, '').some((r) => !r.by);         // records written here under no name: comments, edits, a deletion
  let refreshes = 0;                                                             // how often the layers were rebuilt (a test counts them, #253)
  /** a set that is not painted at first: in Explore, a click on its name shows it, and it stays as it is then */
  const unseen = (set, layers) => { const l = layers.find((x) => x.name === 'trace: ' + set); return merged.quiet.has(set) && !editsOn().some((e) => !e.loaded && (e.data.length || e.cells) && setOf(e) === set) && (!l || l.visible === false); };
  /** a file made by a merge: with a set for each person, or only with labels that a reviewer accepted. What is drawn now is neither */
  const apart = () => merged.whose.size > 0 || merged.accepted.size > 0;
  /** the label set that an edit is painted and saved in: in a merged file a new shape goes into the set of who drew it (#453). `omit`: whether a name stays out */
  const setOf = (e, omit = () => false) => { if (e.loaded || !apart()) return e.task; const who = (e.shape && e.shape.author) || opt.annotator || ''; return personSet(e.task, omit(who) ? '' : who, merged.people, known); };
  const inSets = (edits) => (apart() ? edits.map((e) => { const task = setOf(e); return task === e.task ? e : { ...e, task }; }) : edits);
  /** the layers from the shapes. asWas: a layer that the person hid stays hidden (#580); else they are all shown, as after a new shape */
  function refreshLayers(drop = new Set(), { segOnly = false, asWas = false } = {}) {
    refreshes++;
    if (chosen && !store.shapeEdit(chosen) && !making.some((d) => d.id === chosen)) { sel = drag = null; pick(null); } queueMicrotask(() => heard());
    const tasks = new Set([...editsOn().filter((e) => e.data.length || e.shape || (e.cells && !propsHidden)).map((e) => setOf(e)), ...Object.keys(TRACE_TASKS).filter((t) => ((!apart() || sets.has(t)) && (core.state().layers || []).some((l) => l.name === 'trace: ' + t)) || [...coming.values()].some((x) => !x.role && x.m.task === t))]);
    setLayerList((cur) => {
      // annotations kept from the layer (drawn with Neuroglancer's own tools, or pinned from a link) get the properties an older
      // layer did not have, with their defaults: Neuroglancer refuses an annotation whose props do not match the layer's
      const old = cur.find((l) => l.name === OUTLINES), keep = [...((old && old.annotations) || []).filter((a) => (!/^trace-/.test(a.id || '') || pinned.has(a.id)) && !drop.has(a.id)), ...[...coming.values()].filter((x) => !x.role).map((x) => x.a)]
        .map((a) => (Array.isArray(a.props) && a.props.length < PROP_DEFAULTS.length ? { ...a, props: [...a.props, ...PROP_DEFAULTS.slice(a.props.length)] } : a));
      const out = cur.filter((l) => (segOnly || (l.name !== OUTLINES && !l.name.startsWith(SIDE))) && !/^trace: /.test(l.name)), loaded = hasLoaded();
      const off = (name) => { const l = asWas && cur.find((q) => q.name === name); return { ...(l && l.visible === false ? { visible: false } : {}), ...(l && l.archived ? { archived: true } : {}) }; };
      if (grid) for (const t of tasks) {
        const list = listOf(t), P = { kind: 'trace', task: t, doc, level: grid.level, src: grid.src, ...(loaded ? { loaded: 1 } : {}) };
        out.push({ type: 'segmentation', name: 'trace: ' + t, source: segSource(segUrl(P, nonce + store.rev + (hideRev ? '.' + hideRev : '')), grid.off, grid.level, grid.z), selectedAlpha: fillAlpha(), notSelectedAlpha: 0, tab: 'rendering', ...(unseen(t, cur) ? { visible: false } : {}),
          ...(TRACE_TASKS[list] ? { segmentColors: Object.fromEntries(TRACE_TASKS[list].map((c) => [c, colorOfLabel(listLabel(list, c, className(c))) || COLORS[c]])) } : {}), ...off('trace: ' + t) });   // nuclei: a color for each, as Neuroglancer picks it
      }
      if (segOnly) return out;
      const od = outlineDims(old), names = Object.keys(od), ann = [...keep, ...(grid ? editsOn().filter(drawable).map((e) => outlineAnnotation(e, names)) : [])];
      if (opt.on || ann.length || old) out.push({ type: 'annotation', name: OUTLINES, annotationColor: '#ffe14d', shader: LINE_SHADER, annotationProperties: OUTLINE_PROPS,
        source: { url: 'local://annotations', transform: { outputDimensions: od } }, annotations: ann, ...off(OUTLINES) });
      out.push(...sideOutlines(cur)); return out;
    });
    if (besides.size) sidesChanged();
  }

  // ---- one shape (points on a plane, in the order of `idx`: global by default) -> a vector shape, filled when closed with fill on
  let failWhy = '';
  /** the time of a new shape: now, or just after the last shape when that has a later time (a file from a computer whose clock is ahead): shapes are numbered by it */
  const drawnAt = () => { let t = Date.now(); for (const s of [...store.shapes, ...making]) t = Math.max(t, Date.parse(s.created) + 1 || 0); return new Date(Math.min(t, Date.UTC(9999, 11, 31))).toISOString(); };
  const TOO_SMALL = 'Too small to keep. Zoom in, or draw it larger.';
  const TOO_WIDE = `This outline is too large to fill on this image: the box around it holds more than ${MAX_CUT_BOX / 1e6} million voxels. Turn “Close and fill” off, or draw it in parts.`;
  const fail = (msg, plain) => { failWhy = msg.replace(/^trace: /, ''); note(msg, plain, 'error'); return null; };
  // The viewer's page was loaded again alone, and the page around is about to put its shapes back (#568): what a person does here waits for them
  const shapesOut = () => { try { return window.parent !== window && !!window.parent.__shapesOut && window.parent.__shapesOut(); } catch (e) { return false; } };
  const NOT_BACK = 'the image is not back yet. If it stays away, reload the page';
  /** `limit` ms at most, then it throws (#615). keep: what waits is a new shape. It is not given up, and the page says that it waits */
  const shapesBack = async ({ limit = 60000, keep = false } = {}) => {
    for (let from = Date.now(); shapesOut(); await new Promise((r) => setTimeout(r, 50))) {
      if (Date.now() - from < limit) continue; if (!keep) throw new Error(NOT_BACK);
      note(`trace: a new shape waits: ${NOT_BACK}`, 'The new shape waits for the image, which is not back yet.'); from = Date.now();
    }
  };
  /** The first thing that a person does here, before the shapes of the link are redrawn: these are still to come (serve), in the document and the grid of the link */
  const isImage = (g, asset) => !asset || madeOn(asset, g.asset) || !!(g.z.file && g.z.file.former && g.z.file.former.includes(asset));
  /** shapes still to come of an image that is not the one of the labels here (its layer was taken away, say): they stay outlines, and Save says so (#521) */
  function leaveOut(items, of) {
    for (const x of items) { pinned.add(x.a.id); coming.delete(x.a.id); } foreign.add(of); refreshLayers();
    note(`trace: ${items.length} outlines are of an image that is not on screen`, `${items.length} ${items.length === 1 ? 'shape is' : 'shapes are'} on an image that is not in this view. ${items.length === 1 ? 'It stays an outline' : 'They stay outlines'}, and a new file will not have ${items.length === 1 ? 'it' : 'them'}.`); heard();
  }
  async function linkFirst() {
    if (rebuilding) { await rebuilding.started.catch(() => {}); return; }
    const x = grid || store.edits.length || coming.size ? null : linkItems({ any: true }).items.find((y) => y.m.doc !== doc && !foreign.has(y.m.doc)); if (!x) return;
    const was = doc, at = cleared, l = traceLayers().find((q) => q.P.doc === x.m.doc); for (const y of linkItems(x.m).items) coming.set(y.a.id, y); doc = x.m.doc; comingOn = l && l.P.src && l.P.src.ids ? l.P.src.ids.join('+') : back && back.held ? back.asset : null;
    try { const g = await makeGrid(x.role ? levelAt((await openSource(imageSource(core.state()))).z) : Number.isInteger(x.m.level) ? x.m.level : 0, imageSource(core.state())); if (at !== cleared || grid) return; if (isImage(g, comingOn)) grid = g; else { doc = was; leaveOut([...coming.values()], x.m.doc); } }
    catch (e) { if (at === cleared && !grid) { coming.clear(); doc = was; looks = true; } throw e; }   // so the redraw begins with them, as before
  }
  async function addShape(points, axis, spec, o = {}) {
    const add = async () => { adding++; try { return await makeShape(points, axis, spec, o); } finally { if (!--adding) next = null; } };
    if (o.redraw) return add(); const late = shapesOut(); await shapesBack({ keep: true }); await linkFirst(); return late ? track(add()) : add();   // late: what waited until then is counted anew (endWork)
  }
  /** which image is on screen (#273) and where its strips lie (#295, docs/models/STRIPS.md), as a shape's parameters keep it */
  const drawnOnto = () => { const image = imageOnScreen(), places = placesOnScreen(); return { ...(image ? { image } : {}), ...(places ? { places } : {}) }; };
  async function makeShape(points, axis, spec, { kind = 'freehand', fill = opt.fill, simplify = opt.simplify, smooth = opt.smooth, idx = null, meta = {}, redraw = false, refresh = true, budget = null, quiet = false, into = null, on: asset = null, plane = null } = {}) {
    failWhy = ''; const at = cleared, gone = () => at !== cleared && !!(failWhy = 'cleared');
    let on = redraw || asset ? {} : drawnOnto();                               // a link's redrawn shapes keep what they say
    if (asset && !besides.has(asset)) throw new Error('that image does not stand beside this one'); if (asset) { await firstGrid(); if (!redraw) on = shownAs(besides.get(asset)); }
    const g = asset ? besides.get(asset) : await ensureGrid(redraw), { index, vertices } = pathToPlane(points, axis, idx || dimIdx(), g.off, g.f), ai = AXIS_INDEX[axis], [pa, pb] = inPlaneAxes(axis);
    if (gone()) return null;
    const closed = isClosedKind(kind), filled = closed && !!fill, what = kind === 'line' ? 'line' : kind === 'polygon' ? 'polygon' : 'outline';
    if (vertices.length < minVertices(kind)) return fail(`trace: ${what} too short`, TOO_SMALL);
    if (vertices.length > MAX_VERTICES) return fail(`trace: ${what} has ${vertices.length} points (limit ${MAX_VERTICES}); draw it in parts`);
    // a slab is shown whole, and its label grid can be a little smaller: corrected places can lie before the slab's zero point (zarr.js, widen)
    const L = g.z && g.z.levels[g.level], edge = (a, v) => { const i = AXIS_INDEX[a], s = L && L.frame && L.start[i]; return !!L && !!L.frame && ((v < 0 && v + s >= L.frame.from[i]) || (v >= g.shape[i] && v + s < L.frame.to[i])); };
    const EDGE = 'Nothing is kept here: labels do not reach this edge of the strip.';
    if (index < 0 || index >= g.shape[ai]) { lastTry = { axis, index, kind, idx: idx || dimIdx(), names: names(), p0: points[0], display: core.displayDimensionIndices() }; return fail('trace: the plane is outside the volume', edge(axis, index) ? EDGE : 'Nothing is kept here: this plane is outside the image.'); }
    const why = quiet || asset ? null : unreadable(axis, index); if (why) return fail(NOTHING_THERE(why));
    let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity]; for (const v of vertices) { lo = [Math.min(lo[0], v[0]), Math.min(lo[1], v[1])]; hi = [Math.max(hi[0], v[0]), Math.max(hi[1], v[1])]; }
    const shape2 = [g.shape[AXIS_INDEX[pa]], g.shape[AXIS_INDEX[pb]]], spacing = [g.vs[AXIS_INDEX[pa]], g.vs[AXIS_INDEX[pb]]];
    lastTry = { axis, index, kind, lo: lo.map((v) => +v.toFixed(1)), hi: hi.map((v) => +v.toFixed(1)), shape: shape2, level: g.level, off: g.off };
    const beyond = [pa, pb].some((a, i) => edge(a, Math.floor(lo[i])) || edge(a, Math.ceil(hi[i]) - 1));
    const base = { id: meta.id || shapeId(), kind, closed, fill: filled, mode: filled || redraw ? spec.mode : 'add', cls: spec.cls, label: meta.label || labelFor(spec),
      axis, index, level: g.level, author: meta.author || opt.annotator || 'anonymous', created: meta.created || drawnAt(), ...(shapeName(meta.name) ? { name: shapeName(meta.name) } : {}), ...(shapeNumber(meta.number) ? { number: shapeNumber(meta.number) } : {}), ...(meta.records && meta.records.length ? { records: meta.records } : {}), ...(asset ? { on: asset } : {}), ...(plane ? { plane } : {}) };
    const color = redraw ? shapeColor(meta.color) : shapeColor(meta.color) || colorOfLabel(base.label); if (color) base.color = color;
    if (store.shapes.some((q) => q.id === base.id)) return fail(`trace: a shape with id ${base.id} is already in the view`);
    let e, n = 0, changed = 0, r = null;
    if (filled) {
      const cutBox = plane && tiltedBox(plane, vertices, g.volume), boxVox = plane ? cutBox.box : (hi[0] - lo[0] + 2) * (hi[1] - lo[1] + 2);
      if (budget) {                                                              // on a tilted plane: what the fill looks at, and apart from it the box, which is mostly empty
        const work = plane ? cutBox.work : boxVox, room = plane ? boxVox : 0; if (work > budget.left || room > budget.room) { budget.hit = true; failWhy = 'voxel budget'; return null; }
        budget.left -= work; budget.room -= room;
      }
      if (plane && boxVox > MAX_CUT_BOX) return fail(`trace: ${TOO_WIDE}`);
      if (!plane && boxVox > MAX_BOX) return fail(`trace: this outline spans more than ${MAX_BOX / 1e6}M voxels at label level ${g.level}; zoom in, or clear and start at a coarser zoom`);
      const sim = kind === 'polygon' ? 0 : simplify, smo = kind === 'polygon' ? 0 : smooth, simplifyUm = sim * grain(g) * Math.min(...spacing);   // placed vertices are kept as placed
      r = plane ? await pyFillCut(vertices, plane, g.volume, simplifyUm, smo) : await pyFill(vertices, shape2, spacing, simplifyUm, smo); if (gone()) return null;
      for (const v of r.mask) n += v ? 1 : 0;
      // none of the image's voxel centres: too small, or drawn beside the image, where a larger outline would not help either (#365)
      if (!n) return (plane ? !boxVox : holdsVoxelCentre(r.vertices)) ? fail(`trace: the ${what} is outside the image: it holds no voxel of it`, beyond ? EDGE : 'Nothing is kept here: there is no image where it was drawn.')
        : fail('trace: the outline encloses no voxel centre', TOO_SMALL);
      e = shapeEdit(store.newId(), spec.task, { ...base, vertices: r.vertices, params: meta.params || { simplify_um: +simplifyUm.toFixed(4), smooth: smo, ...(r.custom_fill ? { custom_fill: true } : {}), ...on } }, r);
      changed = changedVoxels(inSets(editsOn(asset)), inSets([e])[0]);                                   // voxels whose label the shape changes; n: voxels inside the outline
    } else {
      // no fill: the vertices on the same 0.1-voxel grid as a filled outline's; a freehand line is simplified as a freehand outline is
      const thin = kind !== 'polygon' && simplify > 0, vs = roundVertices(!thin ? vertices : closed ? simplifyClosed(vertices, simplify * grain(g)) : simplifyOpen(vertices, simplify * grain(g)));
      if (vs.length < minVertices(kind)) return fail(`trace: ${what} too short`, TOO_SMALL);
      const params = meta.params || { ...(thin ? { simplify_vox: simplify } : {}), ...on };
      e = shapeEdit(store.newId(), spec.task, { ...base, vertices: vs, ...(Object.keys(params).length ? { params } : {}) }, null);
    }
    if (!asset && g !== grid && !idle()) return fail('trace: the labels changed while the shape was filled: draw it again');
    if (!asset && g !== grid) { if (store.canRedo && !besides.size) { const rev = store.rev; store = new TraceStore(); store.rev = rev + 1; e = { ...e, id: store.newId() }; } grid = g; }   // its number is the new store's, or the next shape gets the same one and both are deleted together
    if (into) { into.push(e); return e; }                                        // kept together with others: the caller adds them as one step
    if (!redraw && !e.shape.number) e.shape.number = nextNumber(e.shape.label);
    if (redraw) { store.addBase(e); drew.set(store, (drew.get(store) || 0) + 1); } else store.add(e);   // a link's shapes are there from the start, as a file's: undo does not take them off
    const s = e.shape; if (!redraw) { drawnOn.set(s.id, asset ? index : Math.floor(points[0][(idx || dimIdx())[axis]])); if (!sel) pick(s.id, true); }
    last = { id: e.id, sid: s.id, kind, closed, fill: filled, task: e.task, cls: spec.cls, mode: s.mode, axis, index, voxels: changed, inside: n, vertices: s.vertices, level: g.level,
      ...(r ? { a0: r.a0, b0: r.b0, h: r.h, w: r.w } : {}) };
    if (refresh) refreshLayers();
    if (!quiet) note(filled ? `trace: ${spec.mode === 'add' ? 'filled' : 'erased'} ${changed} voxels of ${className(spec.cls)} ${whereOf(s)} `
      + `(${changed === n ? '' : `${n} inside the outline; `}level ${g.level}, ${store.edits.length} edits)`
      : `trace: ${kind} of ${s.vertices.length} points (${className(spec.cls)}, no fill) ${whereOf(s)} (level ${g.level}, ${store.edits.length} edits)`,
      `${filled && spec.mode !== 'add' ? `Cut out: ${named(s.label)}, ${s.on ? whereOf(s) : `plane ${axis} ${planeOf(s)}`}.` : `${sentence(named(s.label)).slice(0, -1)} added to the list.`}${filled && !changed ? ' It changes no label here.' : ''}${filled && beyond ? ' Labels do not reach the edge of the strip, so a part of it is not filled.' : ''}`, 'added', s.id);
    return e;
  }

  // ---- pointer capture on the cross-section panels
  const slicePanelAt = (t) => core.slicePanelAt(t);
  function pointerGlobal(panel, cx, cy) {
    const el = panel.element, pp = panel.projection(), r = el.getBoundingClientRect();
    const sx = pp.logicalWidth && el.clientWidth ? pp.logicalWidth / el.clientWidth : 1, sy = pp.logicalHeight && el.clientHeight ? pp.logicalHeight / el.clientHeight : 1;
    const dx = (cx - (r.left + el.clientLeft + el.clientWidth / 2)) * sx, dy = (cy - (r.top + el.clientTop + el.clientHeight / 2)) * sy;
    return displayToGlobal(viewportToDisplay(pp.invViewMatrix, dx, dy), panel.position(), core.displayDimensionIndices());
  }
  const DRAG_PX = 4, CLICK_PX = 10, CLOSE_PX = 6, DUP_PX = 2;                                   // a press that moves less is a click; a click this close to a polygon's first vertex closes it; one this close to the last vertex adds none
  /** the line as it is drawn: with a tint where it will be filled, red where it cuts out */
  function paint(ov, kind) {
    const color = outlineColor({ cls: opt.cls }), fills = opt.fill && isClosedKind(kind), sub = fills && opt.mode === 'subtract';
    ov.line.setAttribute('fill', !fills ? 'none' : sub ? 'rgba(255,60,60,.15)' : color + '26'); ov.line.setAttribute('stroke', sub ? CUT_COLOR : color);
  }
  function overlay(panel, kind) {
    const r = panel.element.getBoundingClientRect(), NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), line = document.createElementNS(NS, 'polyline');
    svg.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;pointer-events:none;z-index:10000`; svg.setAttribute('data-trace-draft', '');
    line.setAttribute('stroke-width', '1.5'); svg.append(line); document.body.append(svg); const ov = { svg, line, r }; paint(ov, kind); return ov;
  }
  const local = (ev) => `${(ev.clientX - drawing.ov.r.left).toFixed(1)},${(ev.clientY - drawing.ov.r.top).toFixed(1)}`;
  const render = (d = drawing) => d.ov.line.setAttribute('points', [...d.scr, ...(d.hover && d.clicks ? [d.hover] : drawing !== d && isClosedKind(d.kind) ? [d.scr[0]] : [])].join(' '));
  // The points of an outline that is placed by clicks, or is being filled, follow the image when it is moved or zoomed
  function follow(d) {
    if (!d.ov.svg.isConnected) return;
    if (drawing !== d || d.clicks) {
      const r = d.panel.element.getBoundingClientRect(); d.ov.r = r; Object.assign(d.ov.svg.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      d.scr = d.pts.map((g) => { const [x, y] = clientOf(d.panel, g); return `${(x - r.left).toFixed(1)},${(y - r.top).toFixed(1)}`; });
      d.ov.svg.style.display = planeIn(d.panel, d.axis) === d.plane ? '' : 'none'; render(d);
    }
    requestAnimationFrame(() => follow(d));
  }
  // A shape belongs to the plane it began on. While one is drawn, or dragged in Edit, the page does not go to another plane (the wheel and
  // the keys here, the page's own buttons through api.hold), and a point is taken only while that plane is shown.
  const planeIn = (panel, axis) => Math.floor(panel.position()[dimIdx()[axis]] ?? NaN);   // with images side by side each panel has its own
  const HOLD = 'finish the shape first (Enter), or cancel it (Esc)';
  const hold = (what = 'plane') => { if (!drawing && !drag) return false; if (what) note(`trace: the ${what} stays while you draw: ${HOLD}`, `The ${what} stays while you draw. Finish the shape first (Enter), or cancel it (Esc).`, 'hint'); return true; };
  const offPlane = () => { if (planeIn(drawing.panel, drawing.axis) === drawing.plane) return false; note(`trace: the shape began on another plane: no point is added here. Go back to it, or cancel the shape (Esc)`); return true; };
  // Python runs (#450): the shapes and the plane stay as they are until it ends. busyKeys: which keys wait too
  let busyKeys = null, waitWhy = '';
  const busy = () => { if (!busyKeys) return false; note('trace: ' + waitWhy, waitWhy); return true; };
  window.addEventListener('wheel', (ev) => { if (busyKeys && !ev.ctrlKey && !ev.metaKey && slicePanelAt(ev.target)) { stop(ev); busy(); return; } if ((drawing || drag) && !ev.ctrlKey && !ev.metaKey && slicePanelAt(ev.target)) { stop(ev); hold(); } }, { capture: true, passive: false });
  function addPoint(ev) {
    if (offPlane()) return;
    const xy = local(ev), last = drawing.scr[drawing.scr.length - 1];
    if (drawing.clicks && last) { const [lx, ly] = last.split(',').map(Number), [x, y] = xy.split(',').map(Number); if (Math.hypot(x - lx, y - ly) <= DUP_PX) return; }   // the second press of a double-click
    drawing.pts.push(pointerGlobal(drawing.panel, ev.clientX, ev.clientY)); drawing.scr.push(xy);
    drawing.moved = Math.max(drawing.moved, Math.hypot(ev.clientX - drawing.down.x, ev.clientY - drawing.down.y)); render(); if (drawing.clicks) heard();
  }
  const stop = (ev) => { ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation(); };
  // Neuroglancer's buttons on a panel (its corner changes the layout) keep their own clicks while no shape is being placed (#285)
  const onButton = (ev) => !drawing && !!(ev.target && ev.target.closest && ev.target.closest('button, input, select, label'));
  /** how far a press may miss: a finger covers more than the mouse points at. fingers(): a finger works here as in Annotate (Review: it moves the image) */
  let reach = 1, fingers = () => false, penSaid = false;
  let pressed = false;                                                          // the last press went to the drawing: so does its click
  const endDrawing = () => { if (drawing) drawing.ov.svg.remove(); const d = drawing; drawing = null; return d; };
  const placing = (kind) => note(`trace: ${kind} - click to add points; double-click or Enter finishes, a click on the first point closes, Backspace removes the last, Esc cancels`, reach > 1 ? `Tap to add points. A tap on the first point ${opt.fill ? 'finishes' : 'closes it'}.` : `Click to add points. ${opt.fill ? 'Enter closes and fills' : 'Enter ends the line, the first corner closes it'}. Backspace removes the last point, Esc cancels.`, 'hint');
  /** what the shape is when it ends now: a line, as long as nothing closes it */
  const kindNow = (d, shut = false) => (opt.fill || shut ? d.kind : 'line');
  function finish(shut = false) {
    const d = drawing; drawing = null; d.hover = null; d.fill = opt.fill; d.spec.mode = d.fill ? opt.mode : 'add'; if (!d.fill && !d.clicks) shut = endsAtStart(d.scr.map((q) => q.split(',').map(Number)), reach);
    d.simplify = d.clicks ? 0 : opt.simplify; d.kind = kindNow(d, shut); paint(d.ov, d.kind); render(d); d.id = shapeId(); d.created = drawnAt(); d.label = labelFor(d.spec); d.number = nextNumber(d.label); d.author = opt.annotator || 'anonymous';
    making.push(d); if (!sel) pick(d.id, true); else heard(); if (!d.clicks) requestAnimationFrame(() => follow(d));   // its outline stays until the filled shape is there
    const at = cleared; d.slow = setTimeout(() => note('trace: filling the shape (the first one loads Python and takes some seconds)', 'Filling the shape. The first one takes a few seconds.', 'hint'), 700);
    const [pts, where] = pointsOf(d); track(addShape(pts, d.axis, d.spec, { ...where, kind: d.kind, fill: d.fill, simplify: d.simplify, meta: { id: d.id, label: d.label, author: d.author, created: d.created, number: d.number } }).then((e) => { if (!e && at === cleared) failed('shape', failWhy); }, (e) => { if (at !== cleared) return; failed('shape', pyWhy(e)); note('trace error: ' + (e.message || e), `The shape could not be filled: ${pyWhy(e)}.`, 'error'); })
      .finally(() => { if (at !== cleared) return; clearTimeout(d.slow); making.splice(making.indexOf(d), 1); d.ov.svg.remove(); if (chosen === d.id && !store.shapeEdit(d.id)) pick(null); else heard(); }));
  }
  window.addEventListener('click', (ev) => { if (pressed) { pressed = false; stop(ev); } }, true);   // else a point placed on a corner button also changes the layout
  // Space held, or the middle button: the image moves, with any tool, also while a shape is being placed. The drag is Neuroglancer's own; the
  // middle button is given to it as the left one. Pictures beside the stains, where no tool draws, let such a press through (api.moving, #461).
  let hand = false, lent = false;
  const handStyle = document.createElement('style'); handStyle.textContent = '.trace-hand * { cursor:grab !important; } .hw-plain :is(.neuroglancer-display-dimensions-widget, .neuroglancer-data-panel-layout-controls) { display:none !important; } .hw-plain .neuroglancer-panel:only-child { border-color:#000; } .hw-plain .hwv-scale { bottom:54px; } @media (pointer:coarse) { .hw-plain .hwv-scale { bottom:116px; } }'; document.head.append(handStyle);
  const setHand = (on) => { hand = on; document.body.classList.toggle('trace-hand', on); };
  window.addEventListener('keyup', (ev) => { if (ev.key === ' ' && hand) { stop(ev); setHand(false); } }, true);
  window.addEventListener('blur', () => setHand(false));
  const lend = (type, ev, on) => { lent = type === 'mousedown'; on.dispatchEvent(new (type === 'mousedown' ? MouseEvent : PointerEvent)(type, { bubbles: true, cancelable: true, view: window, clientX: ev.clientX, clientY: ev.clientY, button: 0, buttons: type === 'mousedown' ? 1 : 0 })); };
  let middle = false;
  window.addEventListener('pointerup', (ev) => { if (middle && ev.button === 1) { middle = false; lend('pointerup', ev, document); } }, true);
  window.addEventListener('mousedown', (ev) => {
    pressed = false; if (lent) { lent = false; return; }
    if (ev.button === 1 && slicePanelAt(ev.target)) { stop(ev); middle = true; lend('mousedown', ev, ev.target); return; }
    if (hand) return;
    if (!opt.on || busyKeys || onButton(ev) || ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.altKey) return; const panel = slicePanelAt(ev.target);
    if (drawing && drawing.clicks) {                                             // placing vertices by clicks
      if (!panel) return; stop(ev); pressed = true;
      if (panel.element !== drawing.panel.element) { note('trace: place the points on the panel where the shape began (Enter finishes, Esc cancels)'); return; }
      if (offPlane()) return;
      if (drawing.kind === 'polygon' && drawing.pts.length >= 3) { const [x, y] = clientOf(panel, drawing.pts[0]); if (Math.hypot(ev.clientX - x, ev.clientY - y) <= CLOSE_PX * reach) { finish(true); return; } }
      addPoint(ev); return;
    }
    if (!panel) return;
    if (opt.tool === 'edit') { editDown(ev, panel); return; }
    const side = sideOf(panel), axis = panelAxis(panel);
    stop(ev); pressed = true; if (!axis) { note('trace: draw on an x-y, x-z or y-z panel (this one is oblique)'); return; }
    { const why = side ? null : unreadable(axis); if (why) { note('trace: ' + NOTHING_THERE(why)); return; } }
    const kind = opt.tool === 'polygon' ? 'polygon' : 'freehand';
    drawing = { panel, axis, ...(side ? { on: side.asset } : {}), kind, plane: planeIn(panel, axis), clicks: kind === 'polygon', pts: [], scr: [], hover: null, moved: 0, down: { x: ev.clientX, y: ev.clientY }, ov: overlay(panel, kind),
      spec: { task: opt.task, cls: opt.cls, mode: opt.mode } };
    addPoint(ev); if (drawing.clicks) { placing(kind); follow(drawing); }
    if (document.hasFocus && !document.hasFocus()) window.focus();             // Enter / Backspace / Esc must reach this frame (the press itself is cancelled)
  }, true);
  /** the last point of a shape that is placed by clicks; the first one ends it */
  const takeBack = () => { if (drawing.pts.length < 2) return cancel('cancelled'); drawing.pts.pop(); drawing.scr.pop(); render(); note(`trace: removed the last point (${drawing.pts.length} left)`, 'The last point is gone. Click to go on, Enter finishes.', 'hint'); };
  const cancel = (why) => { if (drawing) { endDrawing(); note('trace: ' + why); } };
  window.addEventListener('mousemove', (ev) => {
    if (!drawing) return;
    if (drawing.clicks) { drawing.hover = local(ev); render(); return; }        // no button held: Neuroglancer sees the move too
    if (ev.buttons === 0) { cancel('the button was released outside the view: stroke cancelled'); return; }   // no mouseup reached this page
    addPoint(ev); stop(ev);
  }, true);
  window.addEventListener('blur', () => { if (drawing && !drawing.clicks) cancel('the view lost focus: stroke cancelled'); });
  window.addEventListener('mouseup', (ev) => {
    if (!drawing || ev.button !== 0) return; stop(ev);
    if (drawing.clicks) return;                                                  // vertices are placed on press
    addPoint(ev);
    finish();
  }, true);
  window.addEventListener('dblclick', (ev) => { if (drawing && drawing.clicks) { stop(ev); if (drawing.pts.length >= minVertices(kindNow(drawing))) finish(); } }, true);
  const typing = (ev) => { const t = ev.target; return !!t && (/^(input|textarea|select)$/i.test(t.tagName || '') || !!t.isContentEditable); };
  /** a key for the shape that is being drawn: finish, take back a point, or cancel. False when it means nothing now. The page passes on its own keys */
  function draftPress(key) {
    if (!drawing) return false;
    const act = drawing.clicks ? draftKey(key, kindNow(drawing), drawing.pts.length) : key === 'Escape' ? 'cancel' : null; if (!act) return false;
    if (act === 'finish') finish(); else if (act === 'cancel') cancel('cancelled');
    else if (act === 'pop') takeBack();
    else note(`trace: a ${kindNow(drawing)} needs at least ${minVertices(kindNow(drawing))} points`);
    return true;
  }
  window.addEventListener('keydown', (ev) => {
    if (busyKeys && busyKeys(ev, typing(ev))) { stop(ev); if (!ev.repeat) busy(); return; }
    if (opt.on && ev.key === ' ' && !typing(ev) && !onButton(ev)) {              // in Neuroglancer, Space changes one panel to four: the next shape would land elsewhere (#285)
      stop(ev); setHand(true); return;
    }
    if ((drawing || drag) && (ev.key === 'PageUp' || ev.key === 'PageDown') && !typing(ev)) { stop(ev); hold(); return; }
    if (sel && opt.on && opt.tool === 'edit' && !typing(ev) && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      if (ev.key === 'Escape') { stop(ev); select(null); note('trace: nothing selected', 'Nothing is selected.'); return; }
      if (ev.key === 'Delete' || ev.key === 'Backspace') {                       // the chosen point, else the shape (with Shift always the shape)
        stop(ev); deleteKey(ev); return;
      }
    }
    if (!typing(ev) && draftPress(ev.key)) { stop(ev); return; }                 // keys typed in a form field are the field's
    if (!opt.on || !(ev.ctrlKey || ev.metaKey) || typing(ev)) return;
    const k = ev.key.toLowerCase(); if (k === 'z' && !ev.shiftKey) { stop(ev); api.undo(); } else if (k === 'y' || (k === 'z' && ev.shiftKey)) { stop(ev); api.redo(); }
  }, true);

  // ---- shape editing (issue #147). Hit tests are in screen pixels: a shape's vertices are projected onto the panel through the
  // panel's own view (displayToViewport, the inverse of pointerGlobal's mapping). A shape is editable only on a panel that shows
  // its plane (the panel looks along its axis and the position is inside its label voxel), so an edit never moves it off its plane.
  const VERTEX_PX = 7, EDGE_PX = 6;
  // chosen: the shape that the list marks: selected here, picked in the list, or drawn last (fresh). A picked one is also outlined on the
  // image, with any tool; sel is the one that Edit changes.
  let chosen = null, fresh = false;
  const panelOf = (s) => [...core.viewer.display.panels].filter((q) => q.sliceView && q.element).map((q) => slicePanelAt(q.element)).find((q) => takes(q) && showsPlane(q, s)) || null;
  let sel = null, drag = null, editOv = null, editRaf = 0, editing = Promise.resolve();
  const panelAxis = (panel) => planeAxis(panel.projection().viewportNormal, core.displayDimensionIndices(), names());
  /** A shape is changed on the image that it is drawn on. A picture beside the stains can lie a little off (#306), so the shapes of the stains are not
   *  changed there: it has its own (#461). stained: the panel shows the first image */
  const stained = (panel) => !!panel && !noStain(panel.element), takes = (panel) => stained(panel) || !!sideOf(panel);
  function showsPlane(panel, s) {
    if (!grid || !panel || panelAxis(panel) !== s.axis) return false; const b = sideOf(panel); if (s.on || b) return !!b && b.asset === s.on && near(b, s, panel.position()[dimIdx().z]);
    return inSlab(panel.position()[dimIdx()[s.axis]] ?? NaN, planeSlab(s.index, grid.off[AXIS_INDEX[s.axis]], factorAt(grid.f, s.axis)));
  }
  function clientOf(panel, g) {                                                  // a global point -> client (CSS pixel) coordinates of this frame, the inverse of pointerGlobal
    const el = panel.element, pp = panel.projection(), r = el.getBoundingClientRect(), di = core.displayDimensionIndices();
    const sx = pp.logicalWidth && el.clientWidth ? pp.logicalWidth / el.clientWidth : 1, sy = pp.logicalHeight && el.clientHeight ? pp.logicalHeight / el.clientHeight : 1;
    const [dx, dy] = displayToViewport(pp.invViewMatrix, [0, 1, 2].map((i) => g[di[i]] ?? 0)); return [r.left + el.clientLeft + el.clientWidth / 2 + dx / sx, r.top + el.clientTop + el.clientHeight / 2 + dy / sy];
  }
  const toClient = (panel, s, vertices = s.vertices) => (s.on ? vertices.map((v) => { const g = panel.position().slice(), d = dimIdx(); [g[d.x], g[d.y]] = onIt(besides.get(s.on), v, s); return g; }) : shapeGlobal({ axis: s.axis, vertices }, panel.position(), dimIdx(), grid.off, grid.f)).map((g) => clientOf(panel, g));   // shape vertices
  const toPlane = (panel, axis, x, y, s = null) => { const b = sideOf(panel), g = pointerGlobal(panel, x, y), d = dimIdx(); return b ? fromView(b, g[d.x], g[d.y], s || cutAt(b, g[d.z])) : globalToPlane(g, axis, d, grid.off, grid.f); };
  function hitShape(panel, s, p) {
    const pts = toClient(panel, s), v = nearestVertex(pts, p);
    if (v.d <= VERTEX_PX * reach) return { part: 'vertex', i: v.i, d: v.d };
    const e = nearestEdge(pts, s.closed, p);
    const inside = s.closed && pointInPolygon(pts, p);
    if (e.d <= EDGE_PX * (inside ? Math.min(reach, 1.5) : reach)) return { part: 'edge', i: e.i, at: e.at, d: e.d };   // a finger inside a small shape moves the shape
    if (inside) return { part: 'inside', area: polygonArea(pts), d: Infinity };
    return null;
  }
  // For the label at the pointer: every shape whose area holds the point, the smallest first; a line within a few pixels. The point goes into
  // the units of the shapes, and only a shape whose box holds it is looked at closely: a move of the pointer costs little with many shapes.
  const LINE_PX = 5, boxes = new WeakMap(), boxOf = (rings) => { let b = boxes.get(rings[0]); if (!b) { const [u, v] = [0, 1].map((k) => rings.flat().reduce(([lo, hi], p) => [Math.min(lo, p[k]), Math.max(hi, p[k])], [Infinity, -Infinity])); boxes.set(rings[0], (b = { u, v, area: polygonArea(rings[0]) })); } return b; };
  function shapesAt(x, y) {
    if (drawing || drag) return null; const el = document.elementFromPoint(x, y), panel = el && slicePanelAt(el), dashed = panel ? dashedAt(panel, [x, y], LINE_PX).map(({ s, area }) => ({ id: s.id, color: outlineColor(s), label: { text: s.label.text, source: s.label.source }, cut: s.mode === 'subtract', from: fromWhere(s), area })) : [];
    return [...ownAt(panel, x, y), ...dashed].sort((a, b) => a.area - b.area);
  }
  function ownAt(panel, x, y) {
    const axis = grid && takes(panel) && panelAxis(panel); if (!axis) return []; const side = sideOf(panel), only = side ? side.asset : null;
    const here = toPlane(panel, axis, x, y), [q, r] = [toPlane(panel, axis, x + LINE_PX, y), toPlane(panel, axis, x, y + LINE_PX)], far = [0, 1].map((k) => Math.abs(q[k] - here[k]) + Math.abs(r[k] - here[k])), unit = LINE_PX ** 2 / Math.abs((q[0] - here[0]) * (r[1] - here[1]) - (q[1] - here[1]) * (r[0] - here[0])), found = [];   // unit: pixels of the screen in one of the shape's units
    for (const { shape: s, more } of store.edits) {
      if (!s || (s.on || null) !== only || s.axis !== axis || hidden.has(s.id) || (s.on && !showsPlane(panel, s))) continue; const rings = more ? [s.vertices, ...more] : [s.vertices], b = boxOf(rings), p = s.plane ? toPlane(panel, axis, x, y, s) : here;
      if (p[0] < b.u[0] - far[0] || p[0] > b.u[1] + far[0] || p[1] < b.v[0] - far[1] || p[1] > b.v[1] + far[1]) continue;
      const on = s.closed ? rings.filter((l) => pointInPolygon(l, p)).length % 2 : nearestEdge(toClient(panel, s), false, [x, y]).d <= LINE_PX;   // an odd number of rings: not in a hole
      if (on && showsPlane(panel, s)) found.push({ id: s.id, color: outlineColor(s), label: { text: s.label.text, source: s.label.source }, cut: s.mode === 'subtract', area: s.closed ? b.area * unit : 0 });
    }
    return found;
  }
  // ---- the shapes of one image on the others (#461): a dashed line about where they lie, never a fill, as no alignment is exact. A layer of the page over each
  // panel, for this view only: no link and no file has it, and nothing can be changed there. A shape on the photo shows on all planes: its depth is not known.
  // One on the MRI, or on a stain, shows where the view passes through its own plane
  const nameOfImage = (s) => (s.on ? nameOfRole(besides.get(s.on).role) : firstName), noDepth = (s) => !!s.on && besides.get(s.on).role === 'photo';
  /** the image as the names on the outlines have it: the stain by its letters */
  const shortImage = (s) => (s.on ? nameOfImage(s) : (naming && naming.stain()) || firstName);
  let naming = null;                                                            // the page's names of the shapes (packages/app/src/modes/ui.ts)
  const fromWhere = (s) => `${shortImage(s)}, ${noDepth(s) ? 'depth not known' : 'about here'}`;
  /** the shapes of its own image that a panel shows: no name of a dashed one lies on a smaller one of them */
  const ownHere = (panel) => { const side = sideOf(panel), only = side ? side.asset : null; return store.edits.filter(({ shape: s }) => s && s.closed && (s.on || null) === only && !hidden.has(s.id) && showsPlane(panel, s)); };
  const dashes = new WeakMap(), SVG = 'http://www.w3.org/2000/svg'; let dashRaf = 0;   // panel element -> { svg, g, key, of: [{ s, rings }] }: x and y of the view
  function dashedOn(panel) {
    if (!grid || !store.shapes.length || panelAxis(panel) !== 'z' || !shapesIn(panel.element)) return []; const side = sideOf(panel), z = panel.position()[dimIdx().z]; if (!side && besides.size === 0 && stained(panel)) return [];
    const mineHere = (s) => (side ? s.on === side.asset : !s.on && stained(panel)), b = (s) => besides.get(s.on);
    return store.edits.filter(({ shape: s }) => s && !hidden.has(s.id) && !mineHere(s) && (s.on ? !!b(s).place && near(b(s), s, z) : s.axis === 'z' && inSlab(z, planeSlab(s.index, grid.off[0], factorAt(grid.f, 'z')))));
  }
  const FILL_ONLY = 'Labels of the file without an outline show on the stains only.';
  /** labels of a file that have no outline are not on the photo and the MRI: a line in that view says so */
  function sayFill(panel) {
    const el = panel.element, was = el.querySelector(':scope > [data-trace-fillonly]'), want = !!sideOf(panel) && shapesIn(el) && store.edits.some((e) => !e.shape && !e.removed && !onOf(e) && e.data.length); if (want === !!was) return; if (was) { was.remove(); return; }
    const d = document.createElement('div'); d.setAttribute('data-trace-fillonly', ''); d.textContent = FILL_ONLY; d.style.cssText = 'position:absolute;right:10px;bottom:48px;max-width:60%;padding:2px 8px;border-radius:4px;color:#eee;background:rgba(20,21,26,.86);font:12px/1.5 system-ui,sans-serif;pointer-events:none'; el.append(d);
  }
  function drawDashed() {
    dashRaf = 0; const d = dimIdx(); if (d.x < 0) return;
    for (const p of core.viewer.display.panels) {
      const panel = p.sliceView && p.element && slicePanelAt(p.element); if (!panel) continue; const el = panel.element, edits = dashedOn(panel); let o = dashes.get(el); sayFill(panel);
      if (!edits.length) { if (o) { o.svg.remove(); o.tags.remove(); dashes.delete(el); } continue; }
      if (!o) { const svg = document.createElementNS(SVG, 'svg'), g = document.createElementNS(SVG, 'g'); svg.setAttribute('data-trace-dashed', ''); svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:hidden'; g.setAttribute('fill', 'none'); svg.append(g); const tags = document.createElement('div'); tags.setAttribute('data-trace-tags', ''); tags.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden'; el.append(svg, tags); dashes.set(el, (o = { svg, g, tags, key: '', of: [] })); }
      const own = ownHere(panel), key = JSON.stringify([doc, store.rev, naming && naming.stain(), edits.map((e) => e.shape.id), own.map((e) => e.shape.id), [...besides.values()].map((b) => b.place && (b.place.cut || b.place.m))]);
      if (key !== o.key) {
        o.key = key; const pos = panel.position(), xy = (s, r) => (s.on ? r.map((v) => onIt(besides.get(s.on), v, s)) : shapeGlobal({ axis: 'z', vertices: r }, pos, d, grid.off, grid.f).map((q) => [q[d.x], q[d.y]]));
        o.of = edits.map(({ shape: s, more }) => ({ s, rings: [s.vertices, ...(more || [])].map((r) => xy(s, r)) }));
        o.g.replaceChildren(...o.of.flatMap(({ s, rings }) => { const to = rings.map((r) => `M${r.map((q) => q.join(' ')).join('L')}${s.closed ? 'Z' : ''}`).join(''); return [['#000', 4], [outlineColor(s), 2.5]].map(([c, w]) => { const l = document.createElementNS(SVG, 'path'); l.setAttribute('d', to); l.setAttribute('stroke', c); l.setAttribute('stroke-width', w); l.setAttribute('stroke-dasharray', '8 6'); l.setAttribute('vector-effect', 'non-scaling-stroke'); return l; }); })); nameDashed(o); o.own = own.map(({ shape: s }) => ({ rings: [few(xy(s, s.vertices))], closed: true, size: null }));
      }
      const pos = panel.position().slice(), box = el.getBoundingClientRect(), at = (x, y) => { pos[d.x] = x; pos[d.y] = y; const c = clientOf(panel, pos); return [c[0] - box.left - el.clientLeft, c[1] - box.top - el.clientTop]; }, [O, X, Y] = [at(0, 0), at(1000, 0), at(0, 1000)];
      const m = [(X[0] - O[0]) / 1000, (X[1] - O[1]) / 1000, (Y[0] - O[0]) / 1000, (Y[1] - O[1]) / 1000, ...O]; o.g.setAttribute('transform', `matrix(${m.join(' ')})`); putTags(o, el, m);
    }
  }
  // The name of each dashed outline and the image that it was drawn on. Without room for it, the label at the pointer says it (shapesAt)
  const TAG = 'position:absolute;left:0;top:0;padding:1px 6px;border:1.5px solid;border-radius:4px;color:#fff;background:rgba(20,21,26,.86);font:12px/1.4 system-ui,sans-serif;white-space:nowrap;visibility:hidden';
  const few = (r) => { const n = Math.ceil(r.length / 200); return n > 1 ? r.filter((_, k) => k % n === 0) : r; };
  function nameDashed(o) {
    const names = naming ? naming.names() : new Map(); o.tags.replaceChildren(...o.of.map((q) => {
      const t = document.createElement('div'); t.dataset.of = q.s.id; t.textContent = `${shownText(names.get(q.s.id) ?? named(q.s.label), 28)} · ${shortImage(q.s)}`; t.style.cssText = TAG; t.style.borderColor = outlineColor(q.s); return t; }));
    o.of.forEach((q, i) => { const t = o.tags.children[i]; q.size = [t.offsetWidth, t.offsetHeight]; q.few = q.rings.map(few); });
  }
  function putTags(o, el, m) {
    const to = ([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]], places = placeTags([...o.of.map((q) => ({ rings: q.few, closed: q.s.closed, size: q.size })), ...o.own].map((q) => ({ ...q, rings: q.rings.map((r) => r.map(to)) })), [4, 4, el.clientWidth - 4, el.clientHeight - 4]);
    places.slice(0, o.of.length).forEach((p, i) => { const t = o.tags.children[i].style; t.visibility = p ? 'visible' : 'hidden'; if (p) t.transform = `translate(${p.map((v) => `${Math.round(v)}px`).join()})`; });
  }
  const dashSoon = () => { dashRaf ||= requestAnimationFrame(() => { try { drawDashed(); } catch (e) { dashRaf = 0; /* the views are being rebuilt: the next picture asks again */ } }); };
  core.viewer.display?.updateFinished?.add(dashSoon);
  /** the dashed shapes at a point of the window: `line`: its line is near; else the point is inside, and not in a hole. area: in pixels of the screen, 0 for an open line */
  function dashedAt(panel, p, reach_) {
    const o = dashes.get(panel.element); if (!o) return []; const d = dimIdx(), far = pointerGlobal(panel, p[0] + reach_, p[1]), low = pointerGlobal(panel, p[0], p[1] + reach_), g = pointerGlobal(panel, ...p), max = Math.hypot(far[d.x] - g[d.x], far[d.y] - g[d.y]), at = [g[d.x], g[d.y]];
    const unit = reach_ ** 2 / Math.abs((far[d.x] - g[d.x]) * (low[d.y] - g[d.y]) - (far[d.y] - g[d.y]) * (low[d.x] - g[d.x]));   // pixels of the screen in one voxel of the plane, which need not be square
    return o.of.flatMap(({ s, rings }) => {
      const b = boxOf(rings); if (at[0] < b.u[0] - max || at[0] > b.u[1] + max || at[1] < b.v[0] - max || at[1] > b.v[1] + max) return [];
      const near = Math.min(...rings.map((r) => nearestEdge(r, s.closed, at).d)), line = near <= max, inside = s.closed && rings.filter((r) => pointInPolygon(r, at)).length % 2; return line || inside ? [{ s, d: near, line, area: s.closed ? b.area * unit : 0 }] : [];
    });
  }
  // the shape under a point of a panel: the nearest vertex or edge, else the smallest closed shape around it
  function pickShape(panel, p) {
    let best = null;
    for (const s of store.shapes) {
      if (!showsPlane(panel, s)) continue;
      const h = hitShape(panel, s, p); if (!h) continue;
      if (!best || h.d < best.h.d || (h.d === Infinity && best.h.d === Infinity && h.area < best.h.area)) best = { s, h };
    }
    return best;
  }
  // Delete and Backspace: the chosen point, else the shape (with Shift always the shape). A key that is held or pressed twice for a point must
  // not take the shape too: that needs a pause, or a new choice.
  let pointGone = 0;
  function deleteKey(ev) {
    if (ev.repeat) { if (pointGone) pointGone = Date.now(); return; }              // held: the pause begins when it is let go
    if (!sel) return;
    const { id, vertex: v } = sel, whole = ev.shiftKey || v === null;
    if (!ev.shiftKey && Date.now() - pointGone < (whole ? 1000 : 400)) return;   // the next point is chosen after one is gone
    if (!whole) pointGone = Date.now();
    editShape(id, whole ? { op: 'remove' } : { op: 'delete', i: v }).catch((e) => note('trace: ' + (e.message || e), undefined, 'error'));
  }
  function select(id, panel = sel && sel.panel) {
    pointGone = 0;
    sel = id ? { id, panel: panel || null, vertex: null } : null; drag = null; pick(id);
  }
  function pick(id, isNew = false) {
    chosen = id; fresh = isNew;
    if (chosen && !fresh && !editRaf) editRaf = requestAnimationFrame(drawSelection);
    if ((!chosen || fresh) && editOv) { editOv.remove(); editOv = null; }
    heard();
  }
  // the selection overlay: the outline and its vertices (the chosen one in red), redrawn every frame so it follows pan and zoom
  function drawSelection() {
    editRaf = 0; if (!chosen || fresh) return;
    const e = store.shapeEdit(chosen), s = e && e.shape, vs = drag ? drag.draft : s && s.vertices, edits = !!sel && opt.on && opt.tool === 'edit';
    const old = sel && sel.panel, panel = s && !hidden.has(s.id) && !drawing ? (old && old.element.isConnected && takes(old) && showsPlane(old, s) ? old : panelOf(s)) : null, visible = !!panel;
    if (sel && panel) sel.panel = panel;
    const NS = 'http://www.w3.org/2000/svg';
    if (!editOv) {
      editOv = document.createElementNS(NS, 'svg'); editOv.setAttribute('data-trace-edit', '');
      editOv.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:10000';
      const g = document.createElementNS(NS, 'g'); g.setAttribute('fill', 'none'); editOv.append(g); document.body.append(editOv);
      for (const [c, w] of [['#ffffff', '5'], ['', '2.5']]) { const line = document.createElementNS(NS, 'polyline'); line.setAttribute('stroke', c); line.setAttribute('stroke-width', w); g.append(line); }   // its color on white
    }
    editOv.style.display = visible ? '' : 'none';
    if (visible) {
      const pts = toClient(panel, s, vs), lines = editOv.firstChild.childNodes, closed = s.closed && pts.length > 2, dots = edits ? pts : [];
      for (const l of lines) l.setAttribute('points', [...pts, ...(closed ? [pts[0]] : [])].map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' '));
      lines[1].setAttribute('stroke', cutShown(s) ? CUT_COLOR : outlineColor(s));
      while (editOv.childNodes.length - 1 > dots.length) editOv.lastChild.remove();
      while (editOv.childNodes.length - 1 < dots.length) { const c = document.createElementNS(NS, 'circle'); c.setAttribute('r', reach > 2 ? '8' : '5'); c.setAttribute('stroke', '#14171a'); c.setAttribute('stroke-width', '1.5'); editOv.append(c); }
      dots.forEach(([x, y], i) => { const c = editOv.childNodes[i + 1]; c.setAttribute('cx', x.toFixed(1)); c.setAttribute('cy', y.toFixed(1)); c.setAttribute('fill', i === sel.vertex ? '#ff3c3c' : '#ffffff'); });
    }
    editRaf = requestAnimationFrame(drawSelection);
  }
  // Select: a press on the outline of the selected shape changes it (anywhere in it with Shift). Every other drag is Neuroglancer's own and moves
  // the image, also one that begins in a shape; without a move it was a click, which selects the shape there, or nothing.
  let press = null;
  /** what of the selected shape is at a point of a panel */
  const handleAt = (panel, p) => { const e = sel && grid && store.shapeEdit(sel.id), s = e && !hidden.has(sel.id) && e.shape; return s && takes(panel) && showsPlane(panel, s) ? hitShape(panel, s, p) : null; };
  function clickAt(panel, p) {
    // a line near the point first, of this image before those of others; then the smallest shape of this image around it; then a proposal; then the smallest dashed one
    const hit = pickShape(panel, p), there_ = hit && hit.h.d < Infinity ? [] : dashedAt(panel, p, EDGE_PX * reach), found = hit ? null : proposalAt(panel, p);
    const other = there_.filter((q) => q.line).sort((a, b) => a.d - b.d)[0] || (hit || found ? null : there_.sort((a, b) => a.area - b.area)[0]);
    if (other) {                                                                 // drawn on another image: it is chosen in the view of that image, and changed only there
      const { s } = other, there = !!panelOf(s); select(s.id); const what = `was drawn on the ${nameOfImage(s)}`;
      note(`trace: selected a ${s.kind} that ${what}`, `${sentence(named(s.label)).slice(0, -1)} ${what}. ${there ? 'Change it there' : `To change it, show the ${nameOfImage(s)} in a view`}.`); return;
    }
    if (found) { if (sel) select(null); api.chooseProposal(found.id); return; } if (!hit) { if (sel) { select(null); note('trace: nothing selected', 'Nothing is selected.'); } return; }
    const s = hit.s; if (sel && sel.id === s.id) return; select(s.id, panel);
    note(`trace: selected a ${s.kind} of ${s.vertices.length} points (${className(s.cls)}) ${whereOf(s)}`, `${sentence(named(s.label)).slice(0, -1)} is selected. Drag a point, or drag the outline to add one.`);
  }
  function editDown(ev, panel) {
    if (!grid) return;
    const p = [ev.clientX, ev.clientY], h = handleAt(panel, p);
    if (!h || (h.part === 'inside' && !ev.shiftKey)) { press = { panel, p }; if (!ev.isTrusted) stop(ev); return; }   // a finger's tap is no drag
    stop(ev); sel.panel = panel; const s = store.shapeEdit(sel.id).shape;
    const base = { panel, axis: s.axis, id: s.id, down: p, moved: 0, vertices: s.vertices };
    if (ev.shiftKey || h.part === 'inside') drag = { ...base, kind: 'move', from: toPlane(panel, s.axis, ...p, s), draft: s.vertices.slice() };
    else if (h.part === 'vertex') { sel.vertex = h.i; drag = { ...base, kind: 'vertex', i: h.i, draft: s.vertices.slice() }; }
    else {                                                                       // an edge of the selected shape: a new vertex there
      const draft = s.vertices.slice(); draft.splice(h.i + 1, 0, toPlane(panel, s.axis, ...h.at, s)); sel.vertex = h.i + 1;
      drag = { ...base, kind: 'insert', i: h.i + 1, draft };
    }
    if (!editRaf) editRaf = requestAnimationFrame(drawSelection);
  }
  window.addEventListener('mousemove', (ev) => {
    if (!drag) return; stop(ev);
    if (ev.buttons === 0) { drag = null; return; }                               // released outside the view
    drag.moved = Math.max(drag.moved, Math.hypot(ev.clientX - drag.down[0], ev.clientY - drag.down[1]));
    const e = store.shapeEdit(drag.id); if (!e || !showsPlane(drag.panel, e.shape)) return;   // another plane is shown: the shape is not dragged there
    const q = toPlane(drag.panel, drag.axis, ev.clientX, ev.clientY, e.shape);
    if (drag.kind === 'move') { const d = [q[0] - drag.from[0], q[1] - drag.from[1]]; drag.draft = drag.vertices.map(([a, b]) => [a + d[0], b + d[1]]); }
    else { drag.draft = drag.draft.slice(); drag.draft[drag.i] = q; }
  }, true);
  window.addEventListener('mouseup', (ev) => {
    if (press && ev.button === 0) { const q = press; press = null; if (Math.hypot(ev.clientX - q.p[0], ev.clientY - q.p[1]) < CLICK_PX && opt.on && opt.tool === 'edit') clickAt(q.panel, q.p); return; }
    if (!drag || ev.button !== 0) return; stop(ev);
    const d = drag; drag = null;
    if (d.kind === 'insert' && d.moved < DRAG_PX) { if (sel) sel.vertex = null; return; }   // a click on the outline adds nothing
    const op = d.moved < (d.kind === 'vertex' ? 1 : DRAG_PX) ? null
      : d.kind === 'insert' ? { op: 'insert', i: d.i, v: d.draft[d.i] }
      : d.kind === 'vertex' ? { op: 'move', i: d.i, v: d.draft[d.i] }
      : { op: 'translate', d: [d.draft[0][0] - d.vertices[0][0], d.draft[0][1] - d.vertices[0][1]] };
    if (op) editShape(d.id, op).catch((e) => note('trace: ' + (e.message || e), undefined, 'error'));
  }, true);
  window.addEventListener('dblclick', (ev) => {
    if (!sel || !opt.on || opt.tool !== 'edit') return;
    const panel = slicePanelAt(ev.target), e = store.shapeEdit(sel.id); if (!panel || !e || !takes(panel) || !showsPlane(panel, e.shape)) return;
    const h = hitShape(panel, e.shape, [ev.clientX, ev.clientY]); if (!h || h.part !== 'vertex') return;
    stop(ev); editShape(sel.id, { op: 'delete', i: h.i }).catch((err) => note('trace: ' + (err.message || err)));
  }, true);

  const colored = (s, color) => { const shape = { ...s }; if (color) shape.color = color; else delete shape.color; return shape; };
  const OP_WORDS = { move: 'moved a point', insert: 'added a point', delete: 'deleted a point', translate: 'moved the shape', simplify: 'simplified', close: 'closed', open: 'opened', fill: 'changed the fill', remove: 'deleted the shape', label: 'relabeled', color: 'recolored' };
  // A shape loaded from a file (#254) is edited like a drawn one. The edit stays marked loaded with what the shape was loaded with
  // (its id, author and created time are its own fields, `was` the record of its voxels) and adds a record of its history (#451): who,
  // when, the `kind` of edit, and for its outline or class what made the voxels it replaces; export rewrites that shape in the file and
  // keeps every other one as it was. What a loaded shape must keep says `held`. `touched`: it only takes the new color of its label,
  // which another shape was given: nobody edited it, so it records nothing
  function asLoaded(e, edit, touched = false, kind = 'shape.outline', replaces = true, had = null) {
    if (!e.loaded) {                                                             // drawn here: its author says it. Found by a model and kept (#450): what the person changed is written down from the start
      const made = touched ? null : madeOf(runProvenance(e.shape.params)); if (!made) return edit;
      const h = historyEdit(recordsOf(edit.shape), { shape: edit.shape.id, by: opt.annotator || NO_NAME, kind, ...(replaces ? { from: made } : {}), ...(had ? { had } : {}) }, freshEdits); if (h.id) { freshEdits.add(h.id); mine.add(h.id); }
      return { ...edit, shape: withRecords(edit.shape, h.records) };
    }
    const keep = { loaded: e.loaded, ...(e.fixed ? { fixed: e.fixed } : {}), ...(e.rings ? { rings: e.rings, more: e.more } : {}), ...(e.made ? { made: e.made } : {}), ...(e.was ? { was: e.was } : {}) };
    if (touched) return { ...edit, ...keep, ...(e.edited ? { edited: true } : { touched: true }) };
    const by = opt.annotator || NO_NAME, h = historyEdit(recordsOf(edit.shape), { shape: edit.shape.id, by, kind, ...(replaces && e.was ? { from: e.was } : {}), ...(had ? { had } : {}) }, freshEdits);
    if (h.id) { freshEdits.add(h.id); mine.add(h.id); }
    return { ...edit, ...keep, edited: true, shape: withRecords(edit.shape, h.records) };
  }
  /** what of a loaded shape cannot change, and why: { why, keeps: ['outline' | 'fill' | 'class' | 'delete'] }, or null. Its name and
   *  color can always change. `fixed`: its label set did not split into its shapes (trace.load), so its voxels stay; `made`: it is
   *  not a person's (a model's, a program's, a consensus), and an edit here must not make its voxels truth; `rings`: it has holes or
   *  more than one piece, which an edit of its outline would lose (label schema 1.4.0) */
  function held(e) {
    if (!e || !e.loaded || !e.shape) return null;
    const filled = !!(e.shape.closed && e.shape.fill), cap = (t) => t.charAt(0).toUpperCase() + t.slice(1), why = [], keeps = new Set();
    const add = (text, ks) => { why.push(text); for (const k of ks) keeps.add(k); };
    if (e.fixed) add(e.fixed, filled ? ['outline', 'fill', 'class', 'delete'] : ['fill']);
    if (e.made) add(e.made, ['outline', 'fill', 'class']);
    if (e.rings) add('it has holes or more than one piece', ['outline', 'fill']);
    if (!why.length) return null;
    const ks = ['outline', 'fill', 'class', 'delete'].filter((k) => keeps.has(k)), parts = ks.filter((k) => k !== 'delete');
    const stays = parts.length === 1 ? 'it cannot be filled' : `its ${parts.slice(0, -1).join(', ')} and ${parts.at(-1)} stay as loaded`;
    return { why: `${cap(why.join(', and '))}, so ${stays}${keeps.has('delete') ? ', and it cannot be deleted' : ''}.`, keeps: ks };
  }
  // one edit of shape `id` (a ShapeOp of trace.ts, or { op: 'remove' }): one undo step; the fill is derived again from the new
  // vertices with the page's ng.trace.fill (no simplification or smoothing: the vertices are kept as edited, on the 0.1-voxel grid).
  // Edits run one at a time, in order.
  function editShape(id, op) { refills++; const at = cleared, run = editing.then(() => applyEdit(id, op)).catch((e) => { if (at === cleared) throw e; return null; }).finally(() => { if (at === cleared) refills--; }); editing = run.catch((e) => { failed('change', pyWhy(e)); }); track(editing); return run; }
  /** how long the straight line is that closes an open one */
  function gapText(s, g) {
    const a = s.vertices[0], b = s.vertices.at(-1), um = Math.hypot(...inPlaneAxes(s.axis).map((x, k) => (a[k] - b[k]) * g.vs[AXIS_INDEX[x]]));
    return um >= 1000 ? `${(um / 1000).toFixed(1)} mm` : `${Math.round(um)} µm`;
  }
  const SAID = { add: ['Comment added.', ''], edit: ['Comment changed.', 'undo'], delete: ['Comment deleted.', 'undo'], resolve: ['Resolved.', 'undo'], open: ['Open again.', ''], forget: ['Earlier text removed.', 'undo'] };
  /** one act on the comments of a shape (a CommentAct of comments.ts): one undo step. Nothing is drawn again */
  function comment(e, a) {
    const s = e.shape, before = allRecordsOf(s), had = new Set(before.map((r) => r.id)), copies = copiesOf(s);   // the thread of all copies (#469)
    if (a.op === 'add' && store.shapes.reduce((n, x) => n + ((talkOf(x) || {}).comments || 0), 0) >= COMMENT_LIMITS.file) throw new Error('These shapes have 20,000 comments, and cannot have more.');
    const records = act(before, s.id, opt.annotator || NO_NAME, a, { wrote: mine.has(a.of) }); for (const r of records) if (!had.has(r.id)) mine.add(r.id); if (a.op === 'delete' || a.op === 'forget') renew++;
    if (copies) { const ids = new Set(copies.map((x) => x.id)); store.replaceEach((x) => (x.shape && ids.has(x.shape.id) ? { ...x, shape: withRecords(x.shape, x.shape.id === s.id ? records : withTalk(recordsOf(x.shape), records)) } : x)); }   // each its own history
    else store.replace(e.id, { ...e, shape: withRecords(s, records) });
    last = { op: 'comment', sid: s.id, act: a.op }; note(`trace: comment (${a.op}) on the ${s.kind} ${whereOf(s)}`, ...SAID[a.op]); return last;
  }
  /** What the comments of label documents do to the shapes that are here already (the same ids): a shape gets the records of both, each once. Nothing is
   *  dropped without a word: when there are too many, none is taken */
  function readComments(docs) {
    if (!grid || !store.shapes.length) throw new Error('There are no shapes here to put comments on. Open the file with the shapes first.');
    const got = new Map(); let elsewhere = 0, leftOut = 0; const img = grid.z.file;
    for (const d of docs) {
      const lab = checkLabelFile(d), asset = lab.volume && lab.volume.asset;
      if (asset && !madeOn(asset, grid.asset) && !besides.has(asset) && !(img && img.former && img.former.includes(asset))) throw new Error('These comments belong to another image.');
      for (const a of lab.annotations || []) {
        const list = a && a.properties && a.properties.records; if (list === undefined) continue;
        const r = readRecords(list); leftOut += r.leftOut; r.records = r.records.filter((x) => !isHistory(x));   // the comments only, not how that file's copy was edited (#451)
        if (r.records.length && !store.shapeEdit(a.id)) elsewhere += countComments(r.records).comments; else if (r.records.length) got.set(a.id, joinAll(got.get(a.id) || [], r.records));
      }
    }
    const news = { added: [], changed: [], deleted: [], deletedByOther: [], threads: 0 }, next = new Map(), full = []; let shapes = 0, sum = 0;
    for (const s of store.shapes) {
      let l = recordsOf(s);
      if (got.has(s.id)) {
        const t = takeIn(l, got.get(s.id)); if (t.over) full.push(s); l = t.records; for (const k of ['added', 'changed', 'deleted', 'deletedByOther']) news[k].push(...t.news[k]); news.threads += t.news.threads; if (t.news.added.length) shapes++;
        if (JSON.stringify(l) !== JSON.stringify(recordsOf(s))) next.set(s.id, l);
      }
      sum += l.filter((r) => r.kind === 'comment.add').length;
    }
    if (full.length) throw new Error(`With this file ${full.length === 1 ? `${named(full[0].label)} ${whereOf(full[0])}` : `${full.length} shapes`} would have more than ${COMMENT_LIMITS.shape} comments, or too long a history. That is more than a shape can keep, so nothing was added, and your comments are as they were`);
    if (sum > COMMENT_LIMITS.file) throw new Error('With this file there would be more than 20,000 comments, so nothing was added, and your comments are as they were');
    return { next, news, shapes, elsewhere, leftOut };
  }
  /** only the comments of label documents: one undo step. `ask` gets what they change (News of comments.ts), and nothing happens before it says yes */
  async function addComments(docs, ask) {
    let r = readComments(docs), rev;
    const some = () => r.news.added.length + r.news.changed.length + r.news.deleted.length + r.news.deletedByOther.length + r.news.threads > 0;
    while (some()) {
      rev = store.rev; const was = store;
      if (!(await ask(r.news))) { note('trace: the comments of a file were not added', 'Nothing was added.'); return null; }
      if (store === was && store.rev === rev) break; r = readComments(docs);       // the shapes changed meanwhile: what was said is not true any more
    }
    renew++;
    const { next, news, shapes, elsewhere, leftOut } = r, comments = news.added.length, deleted = news.deleted.length + news.deletedByOther.length, n = (k, what) => (k ? `${what}: ${k}.` : '');
    const changed = store.replaceEach((e) => (e.shape && next.has(e.shape.id) ? { ...e, shape: withRecords(e.shape, next.get(e.shape.id)) } : e));
    const told = [comments ? `New: ${commentsText({ comments, shapes })}.` : '', n(news.changed.length, 'Changed'), n(deleted, 'Deleted'), n(news.threads, 'Resolved or opened again')].filter(Boolean).join(' ');
    const rest = [elsewhere ? `${elsewhere} ${elsewhere === 1 ? 'is' : 'are'} on shapes that are not here.` : '', leftOut ? `${leftOut} could not be read or ${leftOut === 1 ? 'is' : 'are'} over the limit.` : ''].filter(Boolean).join(' ');
    note(`trace: comments of a file: ${comments} new, ${news.changed.length} changed, ${deleted} deleted, ${elsewhere} on other shapes, ${leftOut} left out`,
      `${told || (changed ? 'The comments are up to date now.' : 'No new comments in this file.')}${rest ? ' ' + rest : ''}`, changed ? 'undo' : '');
    return { comments, shapes, changed, elsewhere, leftOut, edited: news.changed.length, deleted };
  }
  async function applyEdit(id, op) {
    const e = store.shapeEdit(id); if (!e) throw new Error(`no shape ${id} in this view`);
    if (op.op === 'comment') return comment(e, op.act);                          // also on a shape of a file: its outline and voxels stay
    const s = e.shape, g = gridOf(s), what = OP_WORDS[op && op.op] || 'edited';
    if (op.op === 'remove') {
      const h = held(e); if (h && h.keeps.includes('delete')) throw new Error(h.why);
      if (e.loaded) {                                                            // export leaves it out of the file (#254); its history stays in the file's own list (#451)
        const h = historyEdit(recordsOf(s), { shape: s.id, by: opt.annotator || NO_NAME, kind: 'shape.delete', of: { id: s.id, author: s.author, created: s.created, from: e.was }, had: s }, freshEdits); freshEdits.add(h.id); mine.add(h.id);
        store.replace(e.id, { id: store.newId(), task: e.task, box: [0, 0, 0, 0, 0, 0], data: new Uint8Array(0), fill: null, loaded: e.loaded, removed: s.id, ...(s.on ? { on: s.on } : {}), gone: h.records.filter(isHistory) });   // its comments go, as before
      }
      else store.remove(e.id);
      numbers.gone(s.label, s.number);                                           // it is not given again; Undo brings the shape back with it
      if (chosen === id) select(null); refreshLayers();
      last = { op: 'remove', sid: id, task: e.task }; note(`trace: deleted the ${s.kind} ${whereOf(s)} (${store.shapes.length} shapes left)`, `${op.called || s.name ? shownText(op.called || s.name) : sentence(named(s.label)).slice(0, -1)} deleted.`, 'undo'); return last;
    }
    if (op.op === 'color') {                                                     // the color of the shape's label: every shape with that label gets it (null: the class color)
      const color = op.color === null ? null : shapeColor(op.color), k = labelKey(s.label); if (op.color !== null && !color) throw new Error('a color is #rrggbb');
      store.replaceEach((x) => (!x.shape || labelKey(x.shape.label) !== k || (x.shape.color || null) === color ? x : asLoaded(x, { ...x, id: store.newId(), shape: colored(x.shape, color) }, x.shape.id !== id, 'shape.color', false))); refreshLayers();
      last = { op: 'color', sid: id, color }; note(`trace: recolored the label ${named(s.label)}`, `${sentence(named(s.label)).slice(0, -1)} has a new color.`); return last;
    }
    if (op.op === 'name') {                                                      // a name of its own; null: named after its label again
      const name = shapeName(op.name), shape = { ...s }; if (name === (s.name || null)) return last; if (name) shape.name = name; else delete shape.name;
      store.replace(e.id, asLoaded(e, { ...e, id: store.newId(), shape }, false, 'shape.name', false)); refreshLayers();
      last = { op: 'name', sid: id, name }; note(`trace: ${name ? 'named' : 'took the name off'} the ${s.kind} ${whereOf(s)}`, name ? 'New name.' : 'It is named after its label again.'); return last;
    }
    if (op.op === 'label') {                                                     // relabel (#148, #149): a list item also sets the class, and so the fill value
      const lab = sanitizeLabel(op.label, isClass); if (!lab) throw new Error('not a label the label schema accepts');
      if (lab.source === 'list' && (lab.list !== listOf(e.task) || !TRACE_TASKS[lab.list].includes(lab.class))) throw new Error(`a label from list ${lab.list} cannot label a shape of label set ${e.task}`);
      const cls = lab.source === 'list' ? lab.class : s.cls, label = { ...lab, class: cls };
      const h = held(e); if (h && h.keeps.includes('class') && cls !== s.cls) throw new Error(h.why);
      const other = labelKey(label) !== labelKey(s.label), number = other ? nextNumber(label) : s.number;   // the number is the label's
      const flat = (l) => JSON.stringify(l, Object.keys(l || {}).sort()); if (cls === s.cls && flat(label) === flat(s.label)) return last;   // the same label: nothing changes
      const edit = asLoaded(e, { ...e, id: store.newId(), shape: colored({ ...s, cls, label, ...(number ? { number } : {}) }, colorOfLabel(label, s.id)), ...(e.data.length ? { fill: s.mode === 'add' ? cls : 0 } : {}) }, false, 'shape.class', cls !== s.cls, other ? s : null);
      if (other) numbers.gone(s.label, s.number); store.replace(e.id, edit); refreshLayers();
      last = { op: 'label', sid: id, task: e.task, cls, label }; note(`trace: relabeled the ${s.kind} ${whereOf(s)} (a ${label.source} label, class ${className(cls)})`, `The label is now ${named(label)}.`); return last;
    }
    const h = held(e); if (h && h.keeps.includes('outline')) throw new Error(h.why);
    const r0 = applyShapeOp(s, op.op === 'close' && op.fill === undefined ? { ...op, fill: opt.fill } : op.op === 'simplify' ? { ...op, tol: op.tol * grain(g) } : op); if (r0.error) throw new Error(r0.error);
    if (r0.vertices.length > MAX_VERTICES) throw new Error(`the shape would have more than ${MAX_VERTICES} points`);
    if (r0.kind === s.kind && r0.closed === s.closed && r0.fill === s.fill && JSON.stringify(r0.vertices) === JSON.stringify(s.vertices)) { if (op.op === 'simplify') note('trace: simplified: no point less', 'It has no point that can go within that distance.'); return last; }   // a move by 0, the same fill: nothing changes
    const [pa, pb] = inPlaneAxes(s.axis), shape2 = [g.shape[AXIS_INDEX[pa]], g.shape[AXIS_INDEX[pb]]], spacing = [g.vs[AXIS_INDEX[pa]], g.vs[AXIS_INDEX[pb]]];
    const next = { ...s, kind: r0.kind, closed: r0.closed, fill: r0.fill };   // a cut-out without its fill is still one: Fill cuts again
    if (h && h.keeps.includes('fill') && !!(next.closed && next.fill) !== !!(s.closed && s.fill)) throw new Error(h.why);
    let edit, n = 0, r = null;
    if (next.closed && next.fill) {
      let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity]; for (const v of r0.vertices) { lo = [Math.min(lo[0], v[0]), Math.min(lo[1], v[1])]; hi = [Math.max(hi[0], v[0]), Math.max(hi[1], v[1])]; }
      if (s.plane ? tiltedBox(s.plane, r0.vertices, g.volume).box > MAX_CUT_BOX : (hi[0] - lo[0] + 2) * (hi[1] - lo[1] + 2) > MAX_BOX) throw new Error(s.plane ? TOO_WIDE : `the edited outline would span more than ${MAX_BOX / 1e6}M voxels`);
      r = await (s.plane ? pyFillCut(r0.vertices, s.plane, g.volume, 0, 0) : pyFill(r0.vertices, shape2, spacing, 0, 0));
      for (const v of r.mask) n += v ? 1 : 0;
      if (!n) throw new Error('the edited outline would enclose no voxel centre: not changed');
      edit = shapeEdit(store.newId(), e.task, { ...next, vertices: r.vertices }, r);
    } else {
      const vs = roundVertices(r0.vertices); if (vs.length < minVertices(next.kind)) throw new Error(`a ${next.kind} needs at least ${minVertices(next.kind)} vertices`);
      edit = shapeEdit(store.newId(), e.task, { ...next, vertices: vs }, null);
    }
    edit = asLoaded(e, edit);
    if (store.shapeEdit(id) !== e) throw new Error('the shape changed while the edit was being filled (undo or another edit): not changed');
    const changed = edit.data.length ? changedVoxels(inSets(editsOn(s.on || null).filter((x) => x !== e)), inSets([edit])[0]) : 0;
    store.replace(e.id, edit); refreshLayers();
    if (sel && sel.id === id && sel.vertex !== null && sel.vertex >= edit.shape.vertices.length) sel.vertex = null;
    last = { op: op.op, sid: id, kind: next.kind, closed: next.closed, fill: next.fill, task: e.task, axis: s.axis, index: s.index, inside: n, voxels: changed, vertices: edit.shape.vertices, level: g.level };
    note(`trace: ${what}: ${next.kind} of ${edit.shape.vertices.length} points ${whereOf(s)}${next.fill ? ` (${n} voxels inside)` : ''}`, op.op === 'close' ? `Closed with a straight line of ${gapText(s, g)}${next.fill ? (s.mode === 'subtract' ? ', and cut out' : ', and filled') : ''}.` : op.op === 'fill' ? (s.mode === 'subtract' ? (next.fill ? 'Cut out again.' : 'It no longer cuts out.') : next.fill ? 'Filled.' : 'Fill removed.') : op.op === 'simplify' ? `Simplified: ${edit.shape.vertices.length} of ${s.vertices.length} points are left.` : op.op === 'open' ? 'It is a line now, without a fill.' : sentence(what), ['close', 'fill', 'open', 'simplify'].includes(op.op) ? 'undo' : '');
    return last;
  }

  // ---- proposals: what a model found (Run, #450), drawn with dashes until the person keeps it. They are in this page only: not in the store, so
  // in no file, link, export, count of unsaved shapes or undo step. Keep makes ordinary outlines of them, without a fill, so that they change
  // no label that is there already. What comes in is numbers, and a label of our own lists or the one the person chose.
  let props = [], chosenProp = null, propRev = 0, propsHidden = false, propOv = null, propRaf = 0, propKey = '', nextProp = 1;
  const PROPOSED = '#4dd8ff', proposalShown = (p) => { const v = core.position()[dimIdx().z] ?? NaN; return v >= p.slab[0] && v < p.slab[1]; };
  const propGlobal = (p, [y, x]) => { const g = core.position().slice(), d = dimIdx(); g[d.x] = x; g[d.y] = y; g[d.z] = p.z; return g; };
  const propPanels = () => (opt.on && !propsHidden ? [...core.viewer.display.panels].filter((q) => q.sliceView && q.element).map((q) => slicePanelAt(q.element)).filter((q) => stained(q) && panelAxis(q) === 'z') : []);
  function setProps(list) {
    props = list; propRev++; if (!props.some((p) => p.id === chosenProp)) chosenProp = null;
    if (props.length && !propRaf) propRaf = requestAnimationFrame(drawProposals); if (!props.length && propOv) { propOv.remove(); propOv = null; } heard();
  }
  function drawProposals() {   // on every frame, and drawn anew only when the shapes, the view or its size changed (the size follows the box a moment later)
    propRaf = 0; if (!props.length) return; propRaf = requestAnimationFrame(drawProposals);
    if (!propOv) { propOv = document.createElement('div'); propOv.setAttribute('data-trace-proposals', ''); propOv.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:9999;overflow:hidden'; document.body.append(propOv); propKey = ''; }
    const here = props.filter(proposalShown), panels = here.length ? propPanels() : [], boxes = panels.map((q) => q.element.getBoundingClientRect());
    const key = JSON.stringify([propRev, here.map((p) => p.id), panels.map((q, i) => [boxes[i].left, boxes[i].top, boxes[i].width, boxes[i].height, q.projection().logicalWidth, q.projection().logicalHeight, ...q.projection().invViewMatrix])]); if (key === propKey) return; propKey = key;
    const NS = 'http://www.w3.org/2000/svg';
    propOv.replaceChildren(...panels.map((panel, i) => {
      const svg = document.createElementNS(NS, 'svg'), r = boxes[i]; svg.style.cssText = `position:absolute;inset:0;width:100%;height:100%;clip-path:inset(${r.top}px ${innerWidth - r.right}px ${innerHeight - r.bottom}px ${r.left}px)`;
      for (const p of here) {
        const q = document.createElementNS(NS, 'polygon'), on = p.id === chosenProp; q.dataset.id = p.id;
        q.setAttribute('points', p.points.map((v) => clientOf(panel, propGlobal(p, v)).map((c) => c.toFixed(1)).join(',')).join(' '));
        q.setAttribute('fill', on ? outlineColor(p.spec) + '40' : 'none'); q.setAttribute('stroke', PROPOSED); q.setAttribute('stroke-width', on ? '3' : '1.5'); q.setAttribute('stroke-dasharray', on ? '9 4' : '6 4'); svg.append(q);
      }
      return svg;
    }));
  }
  /** the proposal under a point of a panel: the smallest one */
  function proposalAt(panel, p) {
    if (!propPanels().some((q) => q.element === panel.element)) return null;
    return props.filter((q) => proposalShown(q) && pointInPolygon(q.points.map((v) => clientOf(panel, propGlobal(q, v))), p)).sort((a, b) => a.area - b.area)[0] || null;
  }
  /** Take in what a run found. z: the plane; slab: the planes that the plane of the run covers; items: [{ points: [[y, x]] in voxels of the image,
   *  area (mm2), holes, cut }]; spec: { task, cls, label }; run: what made them; ran: [y0, y1, x0, x1], where the whole run looked (null: a part was not run); on: drawnOnto() when the run began.
   *  They take the place of open ones that the same model found there on this plane with this label; other open ones stay */
  function propose({ z, slab, items, spec, run, ran = null, on = {} }) {
    const lab = sanitizeLabel(spec.label, isClass); if (!lab || !(TRACE_TASKS[spec.task] || []).includes(spec.cls) || (lab.source === 'list' && lab.list !== spec.task)) throw new Error('choose a label for the shapes');
    if (![z, ...slab].every(Number.isFinite)) throw new Error('the plane of the result is not known');
    const own = { task: spec.task, cls: spec.cls, label: { ...lab, class: spec.cls } }, add = items.filter((q) => q.points.length >= 3 && q.points.length <= MAX_VERTICES && q.points.every((v) => v.every(Number.isFinite)))
      .map((q) => ({ id: 'p' + nextProp++, z, slab, points: q.points, spec: own, area: q.area, holes: q.holes, cut: !!q.cut, run, on }));
    const within = (q) => { const m = [0, 1].map((k) => q.points.reduce((t, v) => t + v[k], 0) / q.points.length); return m[0] >= ran[0] && m[0] <= ran[1] && m[1] >= ran[2] && m[1] <= ran[3]; };
    const again = (q) => ran && q.run.model === run.model && JSON.stringify(q.run.input.assets) === JSON.stringify(run.input.assets) && JSON.stringify(q.spec) === JSON.stringify(own) && z >= q.slab[0] && z < q.slab[1] && within(q);
    setProps([...props.filter((q) => !again(q)), ...add]); return add.length;
  }
  let keeping = false;
  /** make shapes of proposals (those with `ids`, or all), as one undo step. What cannot be kept stays a proposal */
  async function keepShapes(ids = null) {
    const take = props.filter((p) => !ids || ids.includes(p.id)); if (!take.length || keeping) return 0; if (drawing || drag) { hold(); return 0; }
    keeping = true; refills++; const at = cleared;
    try {
      const edits = [], done = new Set(); let why = '';
      for (const p of take) {
        const params = { ...p.on, run: { ...p.run, kept: ids ? 'one by one' : 'all at once', ...(p.holes ? { holes_left_out: p.holes } : {}), ...(p.cut ? { reaches_the_edge: true } : {}) } };
        const e = await addShape(p.points.map((v) => propGlobal(p, v)), 'z', { task: p.spec.task, cls: p.spec.cls, mode: 'add' }, { kind: 'freehand', fill: false, simplify: 0, smooth: 0, quiet: true, refresh: false, into: edits, meta: { label: p.spec.label, params } });
        if (at !== cleared) return 0; if (e) { drawnOn.set(e.shape.id, Math.floor(p.z)); done.add(p.id); } else why = failWhy;
      }
      for (const { shape: s } of edits) s.number = numbers.next(s.label, [...numbered(), ...edits.map((e) => e.shape)]);   // one after another: they come in as one step
      if (edits.length) { store.add(...edits); setProps(props.filter((p) => !done.has(p.id))); refreshLayers(); }
      const n = edits.length, left = take.length - n;
      note(`trace: kept ${n} of ${take.length} shapes that a model found`, `${n === 1 ? `${sentence(named(edits[0].shape.label)).slice(0, -1)} added to the list.` : `${n} shapes added to the list.`}${left ? ` ${left} could not be kept: ${why}.` : ''}`, left ? 'error' : 'undo');
      return n;
    } finally { keeping = false; refills--; heard(); }
  }
  /** take proposals away; returns how many */
  function discardShapes(ids = null) { const rest = ids ? props.filter((p) => !ids.includes(p.id)) : [], n = props.length - rest.length; if (n) setProps(rest); return n; }

  // ---- many small objects as one entry of the list (#681): the nuclei that a model found. They come as a layer over the image, and as one proposal
  // beside it (found). Keep makes one edit of all of them (Edit.cells), in the label set `cells`; the layer goes then, since the labels show them.
  let found = null, nextFound = 1;
  const CELLS = 'cells', cellsOn = () => editsOn().filter((e) => e.cells), cellsEdit = (id) => cellsOn().find((e) => e.cells.id === id), idsNow = () => [...store.shapes.map((q) => q.id), ...cellsOn().map((e) => e.cells.id)];
  /** What a run found: { runs, n } (runsOf) on level `level` of the image `src`, or null: nothing. slab, at: the planes of the image and the middle; covered: mm2 of the
   *  image that were looked at; layers: the result on the image; gone(): takes it off. It takes the place of the one before, as the layer does */
  function proposeCells(o) { found = o && { ...o, id: 'g' + nextFound++ }; heard(); }
  const dropFound = () => { const p = found; if (!p) return 0; found = null; p.gone(); heard(); return 1; };
  /** make one entry of them, as one undo step; 0, and the person is told why, when they stay a proposal */
  async function keepCells() {
    const p = found; if (!p || keeping) return 0; if (drawing || drag) { hold(); return 0; }
    keeping = true; refills++; const at = cleared, no = (why) => { note(`trace: the nuclei were not kept: ${why}`, `Not kept: ${why}.`, 'error'); return 0; };
    try {
      await shapesBack({ keep: true }); await linkFirst(); if (at !== cleared || found !== p) return 0;
      if (editsOn().some((e) => e.unshown)) return no('the open file has more nuclei than this page can show. Save and clear them first');
      const used = !!grid && !unused(); if (used && grid.asset !== p.src.ids.join('+')) return no('the annotations here are on another image. Save and clear them first');
      const g = used ? grid : await makeGrid(p.level, p.src), k = 2 ** p.level, fit = g.level === p.level ? { runs: p.runs, n: p.n, lost: 0 } : fitRuns(p, [k, k, k], typeof g.f === 'number' ? [g.f, g.f, g.f] : g.f, g.shape);
      if (!fit) return no('they are too many for the fine grid of the annotations here. Zoom in, then run again');
      let top = 0; store.holds((e) => { if (e.cells) top = Math.max(top, e.cells.last, e.cells.top || 0); return false; });
      const others = cellsOn().map((e) => e.cells), all = others.map((c) => c.runs), free = freeRuns(fit.runs, all, top + 1); if (!free.n) return no(fit.n ? 'all of them lie on nuclei that are in the list already' : 'they are smaller than the voxels of the annotations here');
      const set = setOf({ task: CELLS }), with_ = cellsOn().filter((e) => setOf(e) === set).map((e) => e.cells), much = tooMuch([...with_.map((c) => c.runs), free.runs], g.shape, (with_.find((c) => c.chunks) || {}).chunks || CELL_CHUNKS, bytesBeside(set), PROJECT_LIMITS.labelBytes); if (much) return no(much);   // what is kept must open here again
      if (at !== cleared || found !== p) return 0; if (g !== grid && !idle()) return no('the annotations changed meanwhile. Try again');
      if (g !== grid) { if (store.canRedo && !besides.size) { const rev = store.rev; store = new TraceStore(); store.rev = rev + 1; } grid = g; }
      const left = [free.taken ? `${free.taken.toLocaleString('en-US')} lie on nuclei that are in the list already` : '', fit.lost ? `${fit.lost.toLocaleString('en-US')} are smaller than the voxels of the annotations here` : ''].filter(Boolean);
      const run = { ...p.run, kept: 'all at once', objects: free.n, covered_mm2: +p.covered.toPrecision(6), ...(free.n < p.n ? { objects_left_out: p.n - free.n } : {}) };
      const cells = { id: `cells-${top + 1}`, runs: free.runs, n: free.n, first: top + 1, last: top + free.n, cls: 2, ...(p.places ? { places: p.places } : {}) };
      store.add({ id: store.newId(), task: CELLS, box: [0, 0, 0, 0, 0, 0], data: new Uint8Array(0), fill: null, prov: runProvenance({ run }, 'these objects'), cells });
      dropFound(); refreshLayers();
      note(`trace: kept ${free.n} of ${p.n} objects that a model found (level ${g.level})`, `${cellsName(cells)} added to the list.${left.length ? ` Left out: ${left.join(', and ')}.` : ''}`, left.length ? 'error' : 'undo');
      return free.n;
    } catch (e) { return no(String(e.message || e).replace(/\.$/, '')); } finally { keeping = false; refills--; heard(); }
  }
  /** the bytes that the labels here take in the file beside the label set `but`: what the opened file has of it, and what was drawn. At most a little more than the file will have */
  const baseSets = new Map();
  function bytesBeside(but) {
    let n = 0; const add = (shape, edits) => {
      const rooms = new Map(), room = (name, chunks, each) => { if (!rooms.has(name)) rooms.set(name, new StoredChunks(shape, chunks, each)); return rooms.get(name); };
      for (const id of new Set(edits.map((e) => e.loaded).filter(Boolean))) {
        const text = bases.get(id); if (!text) continue; let held = baseSets.get(id);
        if (!held || held.text !== text) { const d = JSON.parse(text), l = d.schema === 'allineate.project' ? d.labels : d; baseSets.set(id, held = { text, sets: Object.entries(l.label_sets || {}).map(([name, s]) => ({ name, chunks: s.labels.chunks, each: s.prov ? 3 : 4, keys: Object.keys(s.labels.data).map((k) => k.split('.').map(Number)) })) }); }
        for (const s of held.sets) if (s.name !== but) for (const k of s.keys) room(s.name, s.chunks, s.each).chunk(...k);
      }
      for (const e of edits) if (!e.cells && e.data.length && e.fill !== 0) room(setOf(e), [32, 128, 128], 3).box(e.box);   // a class and a record for each voxel
      for (const r of rooms.values()) n += r.bytes;
    };
    if (grid) add(grid.shape, editsOn()); for (const b of besides.values()) if (b.volume) add(b.volume.shape, editsOn(b.asset));
    return n;
  }
  /** Take a group out: one undo step. One of a file leaves a mark, so that the export takes it out of the file too */
  function removeCells(id) {
    const e = cellsEdit(id); if (!e) throw new Error(`no group ${id} in this view`); const { cells: c } = e;
    if (e.loaded) store.replace(e.id, { id: store.newId(), task: e.task, box: e.box, data: e.data, fill: null, loaded: e.loaded, removed: c.id, dropped: { prov: c.prov_id, cls: c.cls } }); else store.remove(e.id);
    refreshLayers(); note(`trace: deleted a group of ${c.n} objects`, `${cellsName(c)} deleted.`, 'undo'); return last;
  }
  const cellBoxes = new WeakMap(), cellBox = (c) => { if (!cellBoxes.has(c.runs)) cellBoxes.set(c.runs, boxOfRuns(c.runs)); return cellBoxes.get(c.runs); };
  /** the first and the last plane of the image that a group has something on, and its middle */
  function cellsAt(c) {
    const b = cellBox(c); if (!b || !grid) return null; const f = ['z', 'y', 'x'].map((a) => factorAt(grid.f, a)), to = (v, a) => v * f[a] + grid.off[a];
    return { planes: [Math.floor(to(b[0], 0) + 1e-6), Math.ceil(to(b[1], 0) - 1e-6) - 1], y: (to(b[2], 1) + to(b[3], 1)) / 2, x: (to(b[4], 2) + to(b[5], 2)) / 2 };
  }
  /** the groups, as the list shows them. Labeling blind: none, since software found them */
  function groups() {
    const z = core.position()[dimIdx().z]; return propsHidden ? [] : cellsOn().map((e) => {
      const c = e.cells, p = e.prov || {}, run = p.source === 'pseudo' && p.tool === 'allineate.run' ? p.params || {} : null, at = cellsAt(c), planes = at ? at.planes : null;
      return { id: c.id, name: cellsName(c), n: c.n, source: String(p.source || ''), ...(run ? { model: String(p.tool_version || '').replace(/@[0-9a-f]*$/, '') } : {}), ...(run && run.covered_mm2 > 0 && Number.isFinite(run.covered_mm2) ? { area: run.covered_mm2 } : {}), ...(c.places ? { places: c.places } : {}),
        ...(planes ? { planes } : {}), here: !!planes && z >= planes[0] && z < planes[1] + 1, hidden: hidden.has(c.id), saved: isSaved(e), ...(e.loaded ? { loaded: true } : {}) };
    });
  }
  /** to a plane of the group, over its middle; a plane on screen that has some of it stays */
  const toCells = (at) => { const z = core.position()[dimIdx().z], [a, b] = at.planes; return core.moveTo({ y: at.y, x: at.x, ...(z >= a && z < b + 1 ? {} : { z: Math.floor((a + b) / 2) + 0.5 }) }); };
  /** what the page around calls: single shapes and the group are proposals alike. ids: null: all */
  async function keep(ids = null) { const all = !ids, own = !!found && (all || ids.includes(found.id)); return (own ? await keepCells() : 0) + (all || ids.some((id) => !/^g/.test(id)) ? await keepShapes(ids) : 0); }
  function discard(ids = null) { return (found && (!ids || ids.includes(found.id)) ? dropFound() : 0) + discardShapes(ids); }

  // ---- a shared link: rebuild the painted layer from the outlines stored in the view state (the fill is this page's default
  // ng.trace.fill, never code from the link). Bounded: whitelisted label sets / classes / modes only, at most LINK_MAX_OUTLINES
  // outlines of at most MAX_VERTICES points and LINK_MAX_VOXELS bounding-box voxels in total; outlines of labels loaded from a
  // file are never filled (their voxels travel in the exported JSON). Chunks are served as strokes arrive (the layer URL is
  // bumped as the rebuild goes), and a failed rebuild can be retried.
  // A failed rebuild is tried again on a later chunk request (or by wake), 5 s after the failure, at most MAX_REBUILD_TRIES times (issue #69).
  const MAX_REBUILD_TRIES = 3;
  let failedAt = 0, tries = 0, gaveUp = false; const foreign = new Set();
  /** the outlines of document P.doc in the view's outline layer, with their metadata, and the axis indices of their points (in the
   *  outline layer's own dimension order, outlineDims) */
  function linkItems(P) {
    const layers = core.state().layers || [], layer = layers.find((l) => l.name === OUTLINES), sides = layers.filter((l) => l.name.startsWith(SIDE));
    const read = (l, more = {}) => ((l && l.annotations) || []).map((a) => { try { return { a, m: JSON.parse(a.description || ''), ...more }; } catch (e) { return null; } });
    const items = [...read(layer), ...sides.flatMap((l) => read(l, { role: l.name.slice(SIDE.length), layer: l }))]
      .filter((x) => x && x.m && x.m.trace && !!x.role === (typeof x.m.on === 'string') && /^trace-/.test(x.a.id || '') && (P.any || x.m.doc === P.doc));
    return { items, idx: axisIndices(Object.keys(outlineDims(layer))) || dimIdx() };
  }
  /** the volume of an image beside the first one: the one here, else as an outline of the link states it */
  const volumeOn = (on, items) => { const b = besides.get(on), x = !b && items.find((y) => y.m.on === on && y.m.image); return b ? b.volume : x ? besideVolume(x.m.image.volume, on) : null; };
  /** outlines a rebuild would fill and their bounding boxes in label voxels at the label level (for the automatic budget) */
  function estimate({ items, idx }, level) {
    const full = 2 ** Math.max(0, Math.round(+level) || 0); let outlines = 0, voxels = 0;
    for (const { a, m, role } of items) {
      if (outlineSkipReason(m, TRACE_TASKS) || !Array.isArray(a.points) || a.points.length < 4) continue;
      const pts = a.points.slice(0, -1), flat = m.on && readPlane(m.plane); if (flat) { const v = volumeOn(m.on, items); outlines++; if (v && pts.every((p) => Array.isArray(p) && p.length === 3)) voxels += tiltedBox(flat, verticesOf(flat, pts), v).work; continue; } if (role === 'mri') continue;   // without its plane it is left out
      const ax = m.on ? 'z' : constantAxis(pts, idx, 0.1); if (!ax) continue; const at = m.on ? { x: 0, y: 1 } : idx, f = m.on ? 1 : full;
      const span = (i) => { let lo = Infinity, hi = -Infinity; for (const p of pts) { lo = Math.min(lo, p[i]); hi = Math.max(hi, p[i]); } return (hi - lo) / f + 2; };
      const [pa, pb] = inPlaneAxes(ax); outlines++; voxels += span(at[pa]) * span(at[pb]);
    }
    return { outlines: Math.min(outlines, LINK_MAX_OUTLINES), voxels: Math.round(voxels) };
  }
  /** `more`: outlines that are still to come go to the shapes that are here (coming); else those of the link P take the place of all */
  function startRebuild(P, more = null) {
    const prev = { store, saved, doc, grid }, at = cleared;
    let started; const startedP = new Promise((r) => { started = r; });
    const done = (async () => {
      const { items, idx } = more || linkItems(P);
      if (!items.length) { foreign.add(P.doc); started(); return; }               // a request for labels this view does not hold (e.g. a stale one from a previous view): leave this page's labels alone
      // shapes from the outlines' descriptions (shapeMeta; an older link's outline is a filled freehand region with no plane data:
      // its axis is the one its points keep constant); points are in the outline layer's own dimension order
      const skipped = {}, skip = (why, x) => { skipped[why] = (skipped[why] || 0) + 1; if (x) { pinned.add(x.a.id); coming.delete(x.a.id); } }; let ok = []; if (!more) { pinned.clear(); coming.clear(); for (const y of linkItems({ any: true }).items) if (y.m.doc !== P.doc) pinned.add(y.a.id); }   // those of another document stay outlines
      for (const x of items) {
        const need = shapeOf(x).closed ? 4 : 2;
        const why = outlineSkipReason(x.m, TRACE_TASKS) || (!Array.isArray(x.a.points) || x.a.points.length < need ? 'too few points' : x.a.points.length > MAX_VERTICES + 1 ? `more than ${MAX_VERTICES} points` : null);
        if (why) skip(why, x); else ok.push(x);
      }
      if (ok.length > LINK_MAX_OUTLINES) { for (const x of ok.slice(LINK_MAX_OUTLINES)) skip(`over the limit of ${LINK_MAX_OUTLINES} outlines per link`, x); ok = ok.slice(0, LINK_MAX_OUTLINES); }
      sidesOf(items, !more); for (const x of ok) coming.set(x.a.id, x);
      if (!more) { store = new TraceStore(); saved = mark(); doc = P.doc; comingOn = P.src && P.src.ids ? P.src.ids.join('+') : null; const g = await makeGrid(P.level, P.src); if (at !== cleared) return; grid = g; } started();
      const budget = { left: LINK_MAX_VOXELS, room: LINK_MAX_BOXES, hit: false }; let n = 0, lastRefresh = Date.now();
      for (let i = 0; i < ok.length; i++) {
        const x = ok[i], { a, m, s } = x; if (store.shapeEdit(s.id)) { coming.delete(a.id); continue; }   // a file brought it meanwhile
        const side = x.role && besides.get(m.on); if (x.role && !side) { skip('on an image that the link does not describe', x); continue; }
        const plane = side && side.cut ? readPlane(m.plane) : null; if (side && side.cut && !(plane && a.points.every((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)))) { skip('without its place in the image', x); continue; }
        const drawnAs = s.closed ? a.points.slice(0, -1) : a.points, pts = plane ? verticesOf(plane, drawnAs).map(([y, z]) => [0.5, y + 0.5, z + 0.5]) : side ? drawnAs.map((p) => [0.5, p[1], p[0]]) : drawnAs, ax = side ? 'z' : s.axis || constantAxis(pts, idx, 0.1);
        if (!ax) { skip('not on an x-y, x-z or y-z plane', x); continue; }
        const meta = { ...(s.id ? { id: s.id } : {}), label: s.label, author: s.author || 'anonymous', ...(s.created ? { created: s.created } : {}), ...(s.params ? { params: s.params } : {}), ...(s.color ? { color: s.color } : {}), ...(s.name ? { name: s.name } : {}), ...(s.number ? { number: s.number } : {}), ...(left.has(s.id) ? { records: left.get(s.id) } : {}) };
        const made = await addShape(pts, ax, { task: m.task, cls: s.cls, mode: s.mode }, { kind: s.kind, fill: s.fill, simplify: 0, smooth: 0, idx: side ? { z: 0, y: 1, x: 2 } : idx, ...(side ? { on: side.asset } : {}), ...(plane ? { plane } : {}), meta, redraw: true, refresh: false, budget, quiet: true });
        if (at !== cleared) return;                                              // others are to come now
        if (made) { n++; coming.delete(a.id); if (!without.has(idOf(x))) saved = { ...saved, edits: new Set([...saved.edits, store.edits.at(-1)]) }; }   // saved, whatever the person drew meanwhile; not when the last Save was made without it
        else if (!budget.hit) { skip(failWhy.replace(/[;(].*/, '').trim() || 'not drawn', x); rebuildLog.push({ id: a.id, axis: ax, why: failWhy }); }
        if (budget.hit) { skipped[`over the link limit of ${LINK_MAX_VOXELS / 1e6}M voxels`] = ok.length - n; for (const y of ok.slice(i)) { pinned.add(y.a.id); coming.delete(y.a.id); } break; }
        if (Date.now() - lastRefresh > 1500) { lastRefresh = Date.now(); refreshLayers(new Set(), { segOnly: true, asWas: true }); note(`trace: redrawing the link's labels, ${n} of ${ok.length} outlines...`, back || more ? '' : undefined); }
      }
      const custom = ok.some((x) => x.m.custom_fill), sk = Object.entries(skipped).map(([k, v]) => `${v} ${k}`).join(', ');
      linkNote = [P.loaded || skipped['loaded from a label file'] ? 'this link was made after loading labels from a file: those labels are not in links (load the exported JSON instead)' : '',
        custom ? 'some outlines were filled with a custom ng.trace.fill; the link redraws them with the default fill' : ''].filter(Boolean).join('; ');
      // the outlines are redrawn from the rebuilt shapes (so an older link's outlines get their plane data); outlines that were not
      // rebuilt (loaded from a file, over a limit, ...) stay as the link had them (pinned)
      for (const x of items) if (!store.shapeEdit(x.s.id)) numbers.gone(x.s.label, x.s.number);   // not redrawn, but the saved file has it
      numberAll(); awayNow(); if (left.size) {                                                           // comments of shapes that did not come are not here
        for (const q of store.shapes) left.delete(q.id); away = [...left.values()].reduce(alsoAway, away); left.clear();
        const late = new Set(back ? back.changed : []); if (late.size) saved = { ...saved, edits: new Set([...saved.edits].map((e) => { if (!e.shape || !late.has(e.shape.id)) return e; const o = { ...e }; loose.add(o); return o; })) };
      }
      if (own.size) { const missed = notHere([...own]); own.clear(); away = withMissing(away, missed); }   // those the redraw did not bring, over a limit, say (#531)
      refreshLayers(new Set(), { asWas: true });
      note(`trace: redrew ${n} shapes of the link${sk ? ` (skipped: ${sk})` : ''}${linkNote ? '. Note: ' + linkNote : ''}`, back || more ? notBackText(skipped, custom) : undefined);   // a reload: no link to speak of, and only what did not come back
    })();
    redrawing = true; const drawn = () => { if (at === cleared) redrawing = false; }; done.then(drawn, drawn);
    rebuilding = { started: Promise.race([startedP, done]), done }; track(done).catch(() => {}); rebuilding.started.catch(() => {});   // nobody may wait for it (wake)
    done.then(() => { if (foreign.has(P.doc)) rebuilding = null; }, () => {});
    done.then(() => { tries = 0; }, () => {});
    done.catch((e) => { if (at !== cleared) return; failedAt = Date.now(); rebuilding = null; if (!more && !changes() && !making.length) { store = prev.store; saved = prev.saved; doc = prev.doc; grid = prev.grid; coming.clear(); } started(); note(`trace: could not redraw the link's labels (${tries < MAX_REBUILD_TRIES ? 'will retry' : 'gave up'}): ` + (e.message || e)); });
  }
  /** the images beside the first one that the outlines of a link say they are on: not the first one itself. A picture that stands here is known better */
  function sidesOf(items, anew) {
    for (const { m, role, layer } of items) { const at = placeIn(layer), v = isBesideRole(role) && !besides.has(m.on) && m.on !== imageIds() && m.image ? besideVolume(m.image.volume, m.on) : null; const b = besides.get(m.on); if (b && b.z && m.image && (anew || !editsOn(m.on).length) && (m.image.volume.level || 0) !== b.level) Object.assign(b, gridAt(b, m.image.volume.level || 0));
      if (v && (!v.level || role.startsWith('image-'))) besides.set(m.on, besideGrid(role, m.on, v, at && !!at.cut === (role === 'mri') ? at : null)); }
  }
  /** the place of a picture that the layer of its outlines states */
  function placeIn(l) {
    const t = l && l.source && l.source.transform, o = t && t.outputDimensions, m = t && t.matrix;
    if (o && o.x && o.y && o.z && Array.isArray(m) && m.length === 3 && m.every((r) => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite))) return { cut: m.map((r, i) => { const k = o['xyz'[i]][0] * 1e6; return [r[0] / k, r[1] / k, r[2] / k, r[3]]; }), dims: { x: o.x, y: o.y, z: o.z } };
    if (!o || !o.x || !o.y || !Array.isArray(m) || m.length !== 2 || !m.every((r) => Array.isArray(r) && r.length === 3 && r.every(Number.isFinite))) return null;
    const p = m.map(([a, b, c], i) => { const k = o['xy'[i]][0] * 1e6; return [a / k, b / k, c]; }); return Math.abs(p[0][0] * p[1][1] - p[0][1] * p[1][0]) > 1e-12 ? { m: p, dims: { x: o.x, y: o.y } } : null;
  }
  const giveUp = () => { if (!gaveUp) { gaveUp = true; note(`trace: could not redraw the link's labels in ${MAX_REBUILD_TRIES} attempts; reload the page to try again`); } };
  /** The shapes of the outlines of P.doc come into the list. Throws while the person has not agreed to a redraw over the budget (linkGate) */
  function begin(P, id) {
    if (P.doc !== doc && !foreign.has(P.doc) && !store.edits.length && !rebuilding && Date.now() - failedAt > 5000) {
      if (tries >= MAX_REBUILD_TRIES) giveUp();
      else { const link = linkItems(P); if (link.items.length) { try { linkGate(P, estimate(link, P.level), id); } catch (e) { if (!comingAsks) { comingAsks = true; heard(); } throw e; } } comingAsks = false; tries++; startRebuild(P); }   // linkGate throws while the person has not agreed
    }
    if (P.doc === doc && grid && coming.size && !redrawing && !isImage(grid, comingOn)) { doc = Math.random().toString(36).slice(2, 10); leaveOut([...coming.values()], P.doc); return; }
    if (P.doc === doc && grid && coming.size && !redrawing && tries < MAX_REBUILD_TRIES && Date.now() - failedAt > 5000) {   // the rest, beside what the person has drawn; the person is asked first as for a link
      const more = { items: [...coming.values()], idx: linkItems(P).idx }, was = comingAsks; comingAsks = false; try { linkGate(P, estimate(more, P.level), id); } catch (e) { comingAsks = true; } if (was !== comingAsks) heard(); if (!comingAsks) { tries++; startRebuild(P, more); }
    }
  }
  /** the outlines in the view whose shapes are not in the list. Many of the view's notes are not outlines of a shape */
  const onlyOutlines = () => { const items = linkItems({ any: true }).items; if (!items.length) return items; const here = new Set(store.edits.map((e) => e.shape && 'trace-' + e.shape.id)); return items.filter((x) => !here.has(x.a.id)); };
  /** those that a redraw is still to begin with: not those that it left as outlines */
  const toDraw = () => (rebuilding || store.edits.length || gaveUp ? [] : onlyOutlines().filter((x) => !pinned.has(x.a.id) && !foreign.has(x.m.doc)));
  /** the ids of all that a redraw brings, when the person agrees and it does not fail */
  const toCome = () => (tries >= MAX_REBUILD_TRIES && !redrawing ? [] : [...new Set([...coming.values(), ...toDraw()].map(idOf))]);
  // Neuroglancer asks for no part of a layer that is hidden, or beside the view: serve is not called then, and the shapes would not come into the list
  // (#580). So the page looks for itself, a few times a second. What it begins is what serve would, with the same check of the layer's parameters
  // (readable) and the same question to the person. looks: the view changed since the last look
  let looks = true, waking = false; core.viewer.state.changed.add(() => { looks = true; });
  /** agreed: the person may have allowed what waits */
  async function wake(agreed = false) {
    if (agreed) { comingAsks = false; looks = true; } if (waking || redrawing || comingAsks || shapesOut() || Date.now() - failedAt < 5000) return;
    if (coming.size ? !grid || tries >= MAX_REBUILD_TRIES : rebuilding || store.edits.length || gaveUp || !(looks || tries)) return;
    if (!imageIds() || Object.values(dimIdx()).some((i) => i < 0)) return;       // the view is still starting
    if (!core.viewer.layerManager.managedLayers.some((l) => l.name === OUTLINES || l.name.startsWith(SIDE))) return;
    waking = true; looks = false; const at = cleared;
    try {
      const todo = coming.size ? [...coming.values()] : toDraw(); if (!todo.length) return;
      const m = (todo.find((x) => !x.role) || todo[0]).m, l = traceLayers().find((q) => todo.some((x) => x.m.doc === q.P.doc));   // without its layer: from the first outline
      const P = l ? l.P : { kind: 'trace', task: m.task, doc: m.doc, level: m.on ? levelAt((await openSource(imageSource(core.state()))).z) : Number.isInteger(m.level) ? m.level : 0, src: grid ? grid.src : imageSource(core.state()) };
      await readable(P); if (at === cleared) begin(P, l ? l.id : volumeId(P));
    } catch (e) { looks = true; if (!comingAsks) { failedAt = Date.now(); say(`trace: could not redraw the link's labels: ${e.message || e}`); if (++tries >= MAX_REBUILD_TRIES) giveUp(); } } finally { waking = false; }
  }
  async function serve(P, x0, x1, y0, y1, z0, z1, vo, id) {
    begin(P, id);
    if (rebuilding) await rebuilding.started.catch(() => {});
    if (P.doc !== doc) return new Uint32Array((x1 - x0) * (y1 - y0) * (z1 - z0));
    const on = (P.src && P.src.ids && besides.has(P.src.ids.join('+'))) ? P.src.ids.join('+') : null, edits = hidden.size ? editsOn(on).filter((e) => !(e.shape ? hidden.has(e.shape.id) : e.cells && hidden.has(e.cells.id))) : editsOn(on);   // hidden shapes: not in this view's fill
    return renderBox(inSets(edits), P.task, x0 - vo[0], x1 - vo[0], y0 - vo[1], y1 - vo[1], z0 - vo[2], z1 - vo[2]);
  }

  // ---- export / import (label schema JSON)
  const dandisetOf = (im) => { const d = [...new Set(im.files.map((f) => (f.dandi && f.dandi.dandiset) || ''))]; return d.length === 1 && d[0] ? { dandiset: d[0] } : {}; };   // of an opened image
  function volumeDict(g = grid) {
    const at = g === grid ? [...new Set(editsOn().flatMap((e) => (!e.loaded && ((e.shape && e.shape.params && e.shape.params.places) || (e.cells && e.cells.places))) || []))] : [];   // where the strips of the slab lay (#295)
    return { shape: g.shape, voxel_size_um: g.vs, origin_um: g.off.map((o, a) => (o + 0.5 * (typeof g.f === 'number' ? g.f : g.f[a])) * g.sp0[a]), level: g.level, ...(g.z.file ? dandisetOf(g.z.file) : { dandiset: '000108' }), asset: g.asset, ...(g.z.file && g.z.file.content ? { content: g.z.file.content } : {}), ...turned(g), ...(pixelAxes(g).length ? { pixel_axes: pixelAxes(g) } : {}), ...(at.length ? { places: at.length > 1 ? 'mixed' : at[0] } : {}) };
  }
  /** how the file says that its planes are turned: all places are those of the turned image, as it is shown (docs/labels/SCHEMA.md) */
  const turned = (g) => { const o = ((g.z.file && g.z.file.planes) || []).map((p) => p.orientation || 1); return o.some((v) => v !== 1) ? { orientation: o } : {}; };
  // anonymous (issue #76, "Omit my current name"): the records this export adds name "anonymous" instead of the current annotator,
  // in the provenance, as the author of the shapes drawn here under that name, and as who edited a loaded shape (#254)
  // names: false for a project without names, whose writer removes them; a name must not get into the name of a new label set (#453)
  const pixelAxes = (g) => (g.z.file ? ['z', 'y', 'x'].filter((_, a) => g.z.file.voxel[a] === null) : []);   // axes without a known size: 1 stands for a pixel
  const voxelsOf = (e) => (e.cells ? new Uint8Array(e.cells.runs.buffer, e.cells.runs.byteOffset, e.cells.runs.byteLength) : e.data);   // as document_js takes them
  async function exportJson({ anonymous = false, names = true, on = null } = {}) {
    if (!grid || !store.edits.length) throw new Error('nothing traced yet');
    const list = editsOn(on), beside = on && besides.get(on);                    // the document of one image; without shapes on the first one, its document says which image it is
    // a loaded document is the starting point and passes through untouched (ids, provenance, instance sets, points, boxes, ...);
    // only the edits made since are added on top, and the loaded shapes edited or removed here replace theirs (#254); the comments
    // of the file's other shapes go as `records` (#462)
    const baseId = (list.find((e) => e.loaded) || {}).loaded, own = list.filter((e) => !e.loaded || e.edited || e.touched || e.removed), who = opt.annotator || 'anonymous';
    const said = (sh) => (anonymous ? rename(recordsOf(sh), mine, who, NO_NAME) : recordsOf(sh));
    const shapeOf = (sh) => withRecords(anonymous ? { ...sh, ...(sh.author === who ? { author: 'anonymous' } : {}), ...(sh.edited_by === who ? { edited_by: 'anonymous' } : {}) } : sh, said(sh));
    const records = Object.fromEntries(list.filter((e) => e.loaded && e.shape && recordsOf(e.shape) !== (fromFile.get(e.shape.id) || NO_RECORDS)).map((e) => [e.shape.id, said(e.shape)]));   // comments on shapes of the file
    const given = own.length || numbers.given || Object.keys(records).length ? Object.fromEntries(list.filter((e) => e.loaded && e.shape && e.shape.number).map((e) => [e.shape.id, e.shape.number])) : {};   // for shapes of an older file, which has no numbers. A file nobody changed stays as it is
    let off = 0; const meta = own.map((e) => { const m = { task: setOf(e, (name) => !names || (anonymous && name === who)), box: e.box, fill: e.fill, offset: off, length: voxelsOf(e).length, ...(e.shape ? { shape: shapeOf(e.shape) } : {}), ...(e.cells ? { cells: { cls: e.cells.cls } } : {}), ...((q) => (q ? { prov: q } : {}))(e.prov || (e.shape && runProvenance(e.shape.params))),
      ...(e.dropped ? { drop_cells: e.dropped } : e.loaded ? { base_shape: e.removed || e.shape.id, ...(e.removed ? { removed: true } : {}), ...(e.edited ? { edited: true } : {}) } : {}) }; off += voxelsOf(e).length; return m; });
    const data = new Uint8Array(off); let o = 0; for (const e of own) { data.set(voxelsOf(e), o); o += voxelsOf(e).length; }
    const gone = list.filter((e) => e.gone).reduce((l, e) => joinGone(l, e.gone), []);   // shapes deleted here (#451); document_js adds the file's
    const goneSaid = anonymous ? rename(gone, mine, who, NO_NAME) : gone;
    return pyCall(async (py) => { await withLabels(py); const fn = py.pyimport('ng').trace.document_js;
      try { return fn(JSON.stringify(beside ? beside.volume : volumeDict()), JSON.stringify(meta), data, anonymous ? 'anonymous' : who, beside ? `${doc}-${beside.role}` : doc, baseId ? bases.get(baseId) : null, JSON.stringify(records), anonymous ? who : null, JSON.stringify(goneSaid), JSON.stringify(given), numbers.given || own.length ? JSON.stringify(numbers.most(numbered())) : null, !!(beside && beside.cut)); } finally { fn.destroy(); } })
      .catch((e) => { throw new Error(pyWhy(e)); });   // what Python refused, in one line (at the cap of records, say)
  }
  /** the label documents, one for each image: the first image, then those beside it that have shapes: [{ asset (null: the first image), role, text }] */
  async function exportAll(o = {}) {
    const out = [{ asset: null, role: null, text: await exportJson(o) }];   // called: the picture in a sentence
    for (const { asset, role } of besides.values()) if (editsOn(asset).length) out.push({ asset, role, called: nameOfRole(role), text: await exportJson({ ...o, on: asset }) });
    return out;
  }
  // a label file is untrusted input (security review F12, #77): its size is checked before it is read, its structure and caps
  // (label sets, chunks, chunk shape, provenance records, annotations, points per outline, decoded bytes) before Python sees it,
  // and Python decompresses each chunk to exactly its size. What it says about who made it is shown as its own claim.
  const plain = (x, n = 300) => String(x).replace(/[<>&]/g, '').slice(0, n);   // file text in a status line is text, never markup
  async function loadFile(file) {
    try { checkLabelFileSize(file.size, file.name); return await loadJson(await file.text()); }
    catch (e) { note(`trace: did not load ${plain(file.name, 80)}: ${plain(e.message || e)}`); throw e; }
  }
  const pyWhy = (e) => {                                                         // a Python traceback -> its last line, without the exception class
    const m = String((e && e.message) || e).trim();
    return /^Traceback/.test(m) ? m.split('\n').pop().replace(/^[\w.]*(Error|Exception): /, '') : m;
  };
  const madeBy = (items) => {
    const who = [...new Set(items.map((x) => x.prov && plain([x.prov.annotator || x.prov.source, x.prov.tool && `with ${x.prov.tool}`].filter(Boolean).join(' '), 60)).filter(Boolean))];
    return who.length ? `; the file says it was made by ${who.slice(0, 3).join(', ')}${who.length > 3 ? ` and ${who.length - 3} more` : ''} (not verified)` : '';
  };
  // a file made with the strips of the slab at other places than those on screen (#295); a file that does not say: as the archive states them
  const elsewhere = (vol) => { const on = placesOnScreen(), was = vol.places || 'stated'; return !on || on === was ? '' : `. Of note: these labels were made with the strips at ${was === 'mixed' ? 'different' : was} places, the screen shows ${on} ones, so near the edges of the strips they can lie beside the tissue`; };
  /** what a merged file shows, in plain words (#453) */
  function ofPeople(edits) {
    const n = merged.people.filter((p) => p !== NEW).map((p) => plain(p, 40)), rest = n.splice(6).length, on = new Set(edits.filter((e) => e.data.length && !merged.quiet.has(e.task)).map((e) => (merged.accepted.has(e.task) ? '' : merged.whose.get(e.task))));
    const ids = new Map(); for (const { shape, task } of edits) if (shape && merged.whose.has(task)) { const id = shape.id.replace(`${merged.whose.get(task)}/`, ''); ids.set(id, (ids.get(id) || 0) + 1); }   // allineate.merge puts the person before the id
    const twice = [...ids.values()].filter((k) => k > 1).length, last = rest ? `${rest} more` : n.pop(), fill = [on.has('') ? 'the accepted labels' : '', on.has(MERGED) ? 'the merged labels, which nobody has reviewed yet' : ''].filter(Boolean).join(', and ');
    return `${last ? `Merged from the labels of ${n.length ? `${n.join(', ')} and ` : ''}${last}. ` : ''}${merged.people.includes(NEW) ? 'Some shapes were drawn after the merge. ' : ''}${fill ? `Filled: ${fill}. ` : ''}${edits.some((e) => e.shape && merged.whose.has(e.task)) ? 'Outlines: what each person drew. ' : ''}${twice ? `${twice} shape${twice === 1 ? ' is' : 's are'} in the labels of more than one person. ` : ''}Saving keeps everything`;
  }
  /** what a label document holds (readLabels), as edits of the store; `on`: the image beside the first one that it is of */
  function fileEdits(r, bid, level, on = null) {
    const own = on ? { on } : {}, piece = (m) => r.data.slice(m.offset, m.offset + m.length);
    const edits = r.meta.blocks.map((b) => ({ id: store.newId(), task: b.task, box: b.box, data: piece(b), fill: null, prov: b.prov, loaded: bid, ...own }));
    const read = r.meta.outlines.map((o) => readRecords(o.records)), kept = limitFile(read.map((x) => x.records)), talk = { comments: 0, shapes: 0 };
    const leftOut = kept.leftOut + read.reduce((n, x) => n + x.leftOut, 0) + r.meta.outlines.reduce((n, o) => n + (Number.isSafeInteger(o.left_out) && o.left_out > 0 ? o.left_out : 0), 0);   // and what Python's join of copies left out (#469)
    const talkOf = new Map(); r.meta.outlines.forEach((o, i) => { o.records = kept.lists[i]; const one = (o.same && shapeKey({ id: o.id, author: o.author, created: o.created, same: o.same })) || o.id, l = talkOf.get(one);
      if (!l) talkOf.set(one, [...o.records]); else { const ids = new Set(l.map((x) => x.id)); l.push(...o.records.filter((x) => !ids.has(x.id))); } });
    for (const l of talkOf.values()) { const n = countComments(l).comments; talk.comments += n; if (n) talk.shapes++; }   // copies of a shape are one shape, and a comment counts once; copies that stay apart have their own (#469)
    for (const o of r.meta.outlines) {
      const vox = o.mask ? { box: o.mask.box, data: piece(o.mask), fill: o.mode === 'add' ? o.cls : 0 } : { box: [0, 0, 0, 0, 0, 0], data: new Uint8Array(0), fill: null };
      if (!(TRACE_TASKS[listOf(o.task)] && o.vertices.length >= minVertices(o.kind) && o.vertices.length <= MAX_VERTICES)) {   // not a shape here; its voxels still show
        if (o.mask) edits.push({ id: store.newId(), task: o.task, ...vox, loaded: bid, ...own });
        continue;
      }
      edits.push({ id: store.newId(), task: o.task, ...vox, loaded: bid, ...(o.fixed ? { fixed: plain(o.fixed) } : {}), ...(o.made ? { made: plain(o.made) } : {}), ...(Array.isArray(o.rings) && o.rings.length ? { rings: o.rings.length, more: o.rings } : {}), ...(madeOf(o.prov) ? { was: madeOf(o.prov) } : {}),
        shape: { id: o.id, kind: o.kind, closed: isClosedKind(o.kind), fill: !!o.fill && isClosedKind(o.kind), mode: o.mode, cls: o.cls, label: o.label, axis: o.axis, index: o.index, level,
          vertices: o.vertices, author: o.author || '', created: o.created || '', ...(o.params ? { params: o.params } : {}), ...(shapeColor(o.color) ? { color: shapeColor(o.color) } : {}), ...(shapeName(o.name) ? { name: shapeName(o.name) } : {}), ...(shapeNumber(o.number) ? { number: shapeNumber(o.number) } : {}),
          ...(o.edited_by ? { edited_by: plain(o.edited_by, 200), edited: plain(o.edited || '', 40) } : {}), ...(o.records.length ? { records: o.records } : {}), ...(typeof o.same === 'string' && o.same ? { same: o.same.slice(0, 300) } : {}), ...(o.plane ? { plane: o.plane } : {}), ...own } });
    }
    const none = () => ({ box: [0, 0, 0, 0, 0, 0], data: new Uint8Array(0), fill: null, loaded: bid });
    if (!on) for (const c of r.meta.cells || []) edits.push(c.unshown ? { id: store.newId(), task: c.task, ...none(), unshown: c.unshown } : { id: store.newId(), task: c.task, ...none(), prov: c.prov,   // on a picture beside the image they are kept in its file
      cells: { id: `cells-${c.task === CELLS ? '' : `${c.task}-`}${c.first}`, runs: new Uint32Array(piece(c).buffer), n: c.n, first: c.first, last: c.last, cls: c.cls, top: c.top, chunks: c.chunks, prov_id: c.prov_id } });
    for (const e of edits) if (e.shape && e.shape.records) fromFile.set(e.shape.id, e.shape.records);
    if (!edits.length) edits.push({ id: store.newId(), task: Object.keys(TRACE_TASKS)[0], box: [0, 0, 0, 0, 0, 0], data: new Uint8Array(0), fill: null, loaded: bid, ...own });   // keeps the file for export
    return { edits, talk, leftOut };
  }
  /** the text of a label document -> what it holds (trace.load of ng_prelude.py): { meta, data } */
  const readLabels = (text, cut = false) => pyCall(async (py) => { await withLabels(py); const fn = py.pyimport('ng').trace.load_js, t = fn(text, cut);
    try { const meta = JSON.parse(t.get(0)), m = t.get(1), b = m.getBuffer('u8'); const data = b.data.slice(); b.release(); m.destroy(); return { meta, data }; } finally { t.destroy(); fn.destroy(); } })
    .catch((e) => { throw new Error(pyWhy(e)); });
  const contentWarning = (change) => change === 'changed' ? 'The image has changed on DANDI since these labels were made: check that they still fit. ' : change === 'unknown' ? 'This page cannot tell whether the image has changed since these labels were made: DANDI has, or had, no checksum for it. ' : '';
  /** `replace`: the labels take the place of those on screen (a project file), which go only once these are read and checked (#526) */
  async function loadJson(text, replace = false) {
    const at = cleared, d = JSON.parse(text), lab = d && d.schema === 'allineate.project' ? d.labels : d, vol = lab && lab.volume; if (!vol) throw new Error('not a label document (docs/labels/SCHEMA.md)');
    checkLabelFile(d);
    if (vol.asset && !layerOf(vol.asset)) await readImages();                    // then the page knows which strips of these images were stored anew
    // the labels of another image on screen do not mix with the shapes here, nor with those that a reload still brings back
    const apart = () => {
      const used = replace ? null : usedImage(), other = used && vol.asset && !madeOn(vol.asset, used) ? layerOf(vol.asset) : null; if (!other) return; const mine1 = layerOf(used);
      throw new Error(`these labels are of the image layer "${other.name}", and the shapes ${editsOn().some((e) => e.shape) ? 'here' : 'that were deleted here, or are still to come,'} are on ${mine1 ? `"${mine1.name}"` : 'another image'}: save and clear them first`);
    };
    apart(); const src = imageSource(core.state(), (!replace && usedImage()) || vol.asset || null);
    // a slab was named by some of its strips before, and its grid was smaller (#295)
    const named = vol.asset ? vol.asset.split('+') : [], inIt = (a, b) => a.every((id) => b.includes(id)), OLDER = 'These labels were made with an earlier version of this page and cannot be opened here. The file is unchanged.';
    const anew = vol.asset ? imageSources().map((q) => replacedBy(vol.asset, q.ids.join('+'))).find((m) => m && m.filled.length) : null;
    if (anew) throw new Error(`These labels were made before ${anew.filled.length === 1 ? 'a strip' : `${anew.filled.length} strips`} of this slab got room for camera images that are missing. Their places do not hold there, so they cannot be opened here. The file is unchanged.`);
    if (vol.asset && !madeOn(vol.asset, src.ids.join('+')) && src.virtual && named.length > 1 && (inIt(named, src.ids) || inIt(src.ids, named))) throw new Error(OLDER);
    const img = (await openSource(src)).z.file;
    if (vol.asset && !madeOn(vol.asset, src.ids.join('+')) && !(img && img.former && img.former.includes(vol.asset))) throw new Error(`these labels belong to another volume (${vol.asset.slice(0, 40)}...)`);
    if (!replace) { await shapesBack(); await linkFirst(); await redrawn(120000); apart(); }   // the shapes that are still to come stay beside those of the file
    if (!replace && hasLoaded()) throw new Error('labels from a file are already loaded: export (or clear) first, then load the next file');
    // nothing here changes before the whole file was read: one that cannot be opened leaves the view as it was (#453)
    const fits = () => { if (!replace && grid && editsOn().length && grid.level !== vol.level) throw new Error(`labels are at level ${vol.level}, the shapes here at level ${grid.level}: clear all shapes first`); apart(); };
    fits(); const g = !replace && grid && editsOn().length ? grid : await makeGrid(vol.level, src);
    if (String(g.shape) !== String(vol.shape) && src.virtual && vol.asset && !g.z.file) throw new Error(placesFailed(src.ids) ? 'The table with the places of the strips could not be read, so labels cannot be loaded. Reload the page and try again. The file is unchanged.' : OLDER);
    if (String(g.shape) !== String(vol.shape)) throw new Error(`label grid ${vol.shape} does not match level ${g.level} of this volume (${g.shape})`);
    // the labels of an opened image are tied to its pixels: when it had another pixel size (or none) as they were saved, their places follow (#269)
    const px = pixelAxes(g);   // 1 um and a pixel of unknown size are both stored as 1
    if (g.z.file && (vol.voxel_size_um.some((v, a) => Math.abs(v - g.vs[a]) > 1e-9 * g.vs[a]) || (Array.isArray(vol.pixel_axes) ? [...vol.pixel_axes] : []).sort().join() !== [...px].sort().join())) text = rescaleLabels(text, vol.voxel_size_um, g.vs, px);
    const r = await readLabels(text);
    if (at !== cleared) throw new Error('the labels were cleared meanwhile');
    fits();                                                                      // shapes drawn while the file was read
    // loaded voxels are shown as blocks and loaded shapes drawn, in the order they were painted (#254): in a label set that splits
    // into its shapes (trace.load), the blocks hold what no shape covers and each filled shape brings its own voxels (`mask`), so it
    // can be edited as a drawn one is; in a set that does not, the blocks hold every voxel and its shapes come without voxels
    // (`fixed`: why). All are marked, so export keeps the file as it was (but for the shapes edited here) and links say they
    // cannot carry them
    const have = new Set(store.shapes.map((q) => q.id)), dup = replace ? 0 : r.meta.outlines.filter((o) => have.has(o.id)).length;
    if (!replace && (r.meta.cells || []).length && store.holds((e) => !!e.cells)) throw new Error('there are nuclei here already, and this file has nuclei too: export (or clear) first');   // two groups must not have the same numbers
    if (dup) throw new Error(`${dup} shapes of this file are already in the view (an export of this session?): clear first`);
    const was = { grid, store, saved, merged, known, away, doc, comingAsks }, had = [numbers.most([]), numbers.given], lists = [hidden, drawnOn, bases, sets, pinned, mine, fromFile, left, coming, own, without].map((m) => [m, [...m]]);
    const undo = (e) => {                                                        // these cannot be shown: all as it was
      was.store.rev = Math.max(was.store.rev, store.rev) + 1; ({ grid, store, saved, merged, known, away, doc, comingAsks } = was); numbers.clear(); numbers.take(had[0]); numbers.given = had[1];
      for (const [m, all] of lists) { m.clear(); for (const x of all) if (m instanceof Map) m.set(...x); else m.add(x); }
      refreshLayers(); throw e;
    };
    if (replace) try { api.clear(); numbers.clear(); } catch (e) { undo(e); }                      // read and checked: now the labels on screen go (#526)
    const bid = nextBase++;
    if (!grid || !editsOn().length) { if (grid && (grid.level !== g.level || grid.asset !== g.asset) && !besides.size) { store = new TraceStore(); store.rev = was.store.rev + 1; } grid = g; }   // undo steps of another grid do not fit
    for (const [name, s] of Object.entries(lab.label_sets)) sets.set(name, s.task);
    merged = mergedSets(sets, new Set(r.meta.blocks.filter((b) => b.prov.source === 'consensus' && (b.prov.params || {}).status === 'accepted').map((b) => b.task)));
    known = peopleNames([...r.meta.blocks, ...r.meta.outlines], merged.whose);
    const { edits, talk, leftOut } = fileEdits(r, bid, grid.level);
    for (const e of edits) if (e.shape) coming.delete('trace-' + e.shape.id);   // the file brought it
    bases.set(bid, text); store.addBase(...edits); numbers.take(lab.numbers); for (const l of [lab.records, ...edits.map((e) => e.shape && e.shape.records)]) numbers.read(l); numberAll();   // the numbers of shapes that are gone, too
    saved = { ...saved, edits: new Set([...saved.edits, ...edits]) };
    try { refreshLayers(); } catch (e) { store.takeBase(...edits); undo(e); }
    const since = movedSince(vol.asset, grid.asset); if (since.length) shifted = since;
    const nuclei = edits.filter((e) => e.cells).map((e) => cellsName(e.cells)).join(', '), unshown = edits.reduce((n, e) => n + (e.unshown || 0), 0), drawn = edits.filter((e) => e.shape).length, others = r.meta.outlines.length - drawn;
    const change = grid.z.file ? contentChange(vol.content, grid.z.file.content) : 'same', changed = contentWarning(change);
    const tilted = countTilted(lab), lost = `${unshown ? `. ${unshown.toLocaleString('en-US')} nuclei or other objects of this file are too many to show here. Saving keeps them` : ''}${tilted ? `. ${tilted} shape${tilted === 1 ? ' lies on a tilted plane and is' : 's lie on a tilted plane and are'} not shown here. Saving keeps ${tilted === 1 ? 'it' : 'them'}` : ''}${leftOut ? `. ${leftOut} comment record${leftOut === 1 ? ' was' : 's were'} left out: not readable, or over the limit` : ''}`;
    note(`trace: ${changed}loaded ${r.meta.blocks.length} label blocks and ${drawn} outlines${nuclei && `, and ${nuclei}`} (level ${grid.level})${others ? `, and keeps ${others} that belong to no labels shown here` : ''}${talk.comments ? `, ${commentsText(talk)}` : ''}${madeBy([...r.meta.blocks, ...r.meta.outlines])}; links cannot carry loaded labels, export instead${elsewhere(vol)}${lost}`, ...(merged.people.length ? [`${changed}${ofPeople(edits)}${elsewhere(vol)}${lost}.`, 'read'] : changed || lost ? [`${changed}Loaded: ${r.meta.blocks.length} label blocks and ${drawn} outlines${nuclei && `, and ${nuclei}`}${elsewhere(vol)}${lost}.`] : []));
    return { blocks: r.meta.blocks.length, outlines: drawn, nuclei, changed: change === 'changed', merged: merged.people.length ? `. ${ofPeople(edits)}` : '' };
  }

  /** An image stands beside the first one now: shapes can be on it, in a document of their own (#461). src: as openSource takes it. pixels: its size is not
   *  known, and its voxels of 1 um stand for pixels. transform: the one of its layer (x, y and z of the picture first); without it, it cannot be drawn on. from: what
   *  says where it lies. cut: of a picture that the views cut at an angle, its place and its grid (CutImage of slab-mri.ts) */
  async function standBeside({ role, src, transform = null, pixels = false, from = '', cut = null, called = '', own = '', view = '' }) {
    if (role === 'mri') mriName = called || 'MRI';
    if (own) firstName = own;
    const asset = src.ids.join('+'), g = await makeGrid(0, src); if (g.asset === imageIds()) throw new Error('this is the first image');
    if ([...besides.values()].some((q) => q.role === role && q.view && view && q.view !== view)) {   // two names that a label document cannot tell apart
      const name = view.replace(/^image:/, ''); note(`trace: nothing can be drawn on ${name}: another image of this section has almost the same name`, `Nothing can be drawn on ${name}: another image of this section has almost the same name.`, 'error'); throw new Error('another image has almost the same name');
    }
    const before = besides.get(asset);
    const b = besideGrid(role, asset, cut ? cut.volume : { ...volumeDict(g), ...(pixels ? { pixel_axes: ['z', 'y', 'x'] } : {}) }); b.src = src; b.view = view;
    b.zarr = role.startsWith('image-') && !!g.z.file;   // a section can have no depth: its fill then takes the form of an image from a file, as on the first image
    if (cut) {
      const { rows, dims } = cut, corner = b.volume.origin_um.map((o, a) => o - 0.5 * b.volume.voxel_size_um[a]).reverse(); b.place = { cut: rows, dims, ...(from ? { from } : {}) }; b.standing = true; watchPlane();
      b.at = { outputDimensions: dims, matrix: rows.map((r, i) => { const k = dims['xyz'[i]][0] * 1e6; return [r[0] * k, r[1] * k, r[2] * k, r[0] * corner[0] + r[1] * corner[1] + r[2] * corner[2] + r[3]]; }) };   // of the fill, whose first voxel begins at 0
    } else if (transform) {
      const rows = ['x', 'y', 'z'].map((k) => transform.matrix[Object.keys(transform.outputDimensions).indexOf(k)]), last = rows[0].length - 1, um = (k) => transform.outputDimensions[k][0] * 1e6;
      b.at = { outputDimensions: Object.fromEntries(['x', 'y', 'z'].map((k) => [k, transform.outputDimensions[k]])), matrix: rows.map((r) => [r[0], r[1], r[2], r[last]]) };
      b.place = { m: [0, 1].map((i) => [rows[i][0] * g.vs[2] / um('xy'[i]), rows[i][1] * g.vs[1] / um('xy'[i]), rows[i][last]]), dims: { x: transform.outputDimensions.x, y: transform.outputDimensions.y }, ...(from ? { from } : {}) }; b.standing = true; watchPlane();
    }
    if (role.startsWith('image-') && g.z.file && b.place) { b.z = g.z; b.m0 = b.place.m; if (before && before.level && !idleOn(asset)) Object.assign(b, gridAt(b, before.level)); }   // shapes of a link or a reload keep their level
    for (const q of besides.values()) if (q.role === role) q.standing = q === b;   // one picture for each role
    besides.set(asset, b); if (editsOn(asset).length) refreshLayers(new Set(), { asWas: true }); else sidesChanged(); return asset;
  }
  /** The shapes that a project file has on an image beside the first one, in place of those that an earlier document brought. They are saved, and no undo step.
   *  Throws, and nothing has changed, when they do not fit, or when the person changed something there meanwhile */
  async function loadBeside(asset, text) {
    const at = cleared, g = besides.get(asset), lab = checkLabelFile(JSON.parse(text)), vol = lab.volume; if (!g || vol.asset !== asset) throw new Error('these labels belong to an image that is not here');
    const to = vol.level === g.level ? g : g.z && vol.level >= 0 && vol.level <= g.z.top ? { ...g, ...gridAt(g, vol.level) } : null;
    if (!to || String(vol.shape) !== String(to.shape) || vol.voxel_size_um.some((v, a) => Math.abs(v - to.volume.voxel_size_um[a]) > 1e-6 * v) || (g.cut && vol.origin_um.some((v, a) => Math.abs(v - to.volume.origin_um[a]) > 1e-3 * vol.voxel_size_um[a]))) throw new Error('these labels are on another grid than the image');
    await shapesBack(); await linkFirst(); await redrawn(120000); await firstGrid();
    const r = await readLabels(text, !!g.cut); if (at !== cleared) throw new Error('the labels were cleared meanwhile');
    const old = editsOn(asset), there = new Set(old), have = new Set(store.edits.filter((e) => e.shape && !there.has(e)).map((e) => e.shape.id));
    if (old.some((e) => !isSaved(e)) || store.holds((e) => onOf(e) === asset && !there.has(e))) throw new Error('its shapes were changed here');
    if (r.meta.outlines.some((o) => have.has(o.id))) throw new Error('some of these shapes are here already, on another image');
    const bid = nextBase++, { edits } = fileEdits(r, bid, vol.level, asset);
    if (to !== g) Object.assign(besides.get(asset), gridAt(g, vol.level));
    if (old.length) store.takeBase(...old); bases.set(bid, text); store.addBase(...edits); numbers.take(lab.numbers); for (const l of [lab.records, ...edits.map((e) => e.shape && e.shape.records)]) numbers.read(l); numberAll();
    saved = { ...saved, edits: new Set([...[...saved.edits].filter((e) => !there.has(e)), ...edits]) }; refreshLayers(new Set(), { asWas: true });
    if (g.z?.file) {
      const warning = contentWarning(contentChange(vol.content, g.z.file.content));
      if (warning) { const message = `${nameOfRole(g.role)}: ${warning.trim()}`; note(`trace: ${message}`, message); }
    }
    return edits.filter((e) => e.shape).length;
  }

  // ---- outlines drawn with Neuroglancer's polyline tool in the "trace outlines" layer
  const ngLines = () => ((core.state().layers || []).find((l) => l.name === OUTLINES)?.annotations || []).filter((a) => a.type === 'polyline' && !/^trace-/.test(a.id || '')).length;
  async function fillPolylines() {
    const layer = (core.state().layers || []).find((l) => l.name === OUTLINES), idx = dimIdx(), used = new Set(), at = cleared; let n = 0;
    for (const a of (layer && layer.annotations) || []) {
      if (a.type !== 'polyline' || /^trace-/.test(a.id || '')) continue;
      const pts = a.points.length > 3 && a.points[0].every((v, i) => Math.abs(v - a.points[a.points.length - 1][i]) < 1e-6) ? a.points.slice(0, -1) : a.points, ax = constantAxis(pts, idx, 0.5);
      if (!ax) { note('trace: a line is not on an x-y, x-z or y-z plane; skipped', 'A line is not on an x-y, x-z or y-z plane. It was left out.'); continue; }
      if (await addShape(pts, ax, { task: opt.task, cls: opt.cls, mode: opt.mode }, { kind: 'freehand', fill: true, refresh: false })) { used.add(a.id); n++; }
      if (at !== cleared) return 0;
    }
    refreshLayers(used); if (!n) note('trace: no lines to fill', 'There are no lines drawn with the tool of Neuroglancer.'); return n;
  }

  let outlined = { list: [] };
  /** what an undo or redo did, by name: the shape may be on another plane, and then this line is all that shows it */
  function whatChanged(was, now, what) {
    const by = (list) => new Map(list.filter((e) => !e.dropped).map((e) => [e.shape ? e.shape.id : e.cells ? e.cells.id : e.id, e])), a = by(was), b = by(now);
    const tell = (list, does) => { if (!list.length) return []; const s = list[0].shape; if (list.length === 1 && list[0].cells) return [`${cellsName(list[0].cells)} ${does(list[0].cells.n > 1)}`]; return [`${list.length > 1 || !s ? `${list.length} shape${list.length > 1 ? 's' : ''}` : `${named(s.label)} ${whereOf(s)}`} ${does(list.length > 1)}`]; };
    const onlyTalk = (x, y) => x !== y && !!x.shape && !!y.shape && x.data === y.data && x.fill === y.fill && recordsOf(x.shape) !== recordsOf(y.shape) && JSON.stringify({ ...x.shape, records: 0 }) === JSON.stringify({ ...y.shape, records: 0 });
    const talked = (list) => (list.length ? [`the comments on ${list.length > 1 ? `${list.length} shapes` : `${named(list[0].shape.label)} ${whereOf(list[0].shape)}`} are ${what === 'undo' ? 'as before the last change' : 'changed again'}`] : []);
    return [...tell([...a].filter(([k]) => !b.has(k)).map(([, e]) => e), (n) => `${n ? 'are' : 'is'} taken away`), ...tell([...b].filter(([k]) => !a.has(k)).map(([, e]) => e), (n) => `${n ? 'are' : 'is'} back`),
      ...talked([...b].filter(([k, e]) => a.has(k) && onlyTalk(a.get(k), e)).map(([, e]) => e)), ...tell([...b].filter(([k, e]) => a.has(k) && a.get(k) !== e && !onlyTalk(a.get(k), e)).map(([, e]) => e), (n) => (what === 'undo' ? `${n ? 'are' : 'is'} as before the last change` : `${n ? 'are' : 'is'} changed again`))].join('; ');
  }
  // One step of the page that is no shape: a class took the place of a typed label (packages/app/site/shell.js). Undo reaches it once all that came after it is
  // undone, so it never takes a shape back in its place; redo only while nothing else has happened.
  let aside = null; const place = () => store.depth + making.length + refills + (drawing && drawing.clicks ? drawing.pts.length / 1e6 : 0);
  const asideNext = (what) => !!aside && aside.store === store && !(drawing && !drawing.clicks) && (aside.undone ? what === 'redo' && aside.rev === store.rev && place() === aside.place : what === 'undo' && place() <= aside.place);
  function step(what) {
    if (drag) { note(`trace: finish the change first (release the button), then ${what}`, `Release the button first, then ${what}.`); return false; }
    if (asideNext(what)) { Object.assign(aside, { undone: what === 'undo', rev: store.rev, place: place() }); aside[what](); return true; }
    if (drawing) {                                                               // in the middle of a shape: the last point, never an older shape
      if (what === 'undo' && drawing.clicks) takeBack(); else note(`trace: finish the shape first (Enter), or cancel it (Esc), then ${what}`, `Finish the shape first (Enter), or cancel it (Esc). Then ${what}.`, 'hint');
      return false;
    }
    if (making.length || refills) { note(`trace: wait until the last shape is filled, then ${what}`, `The last shape is still being filled. Then ${what}.`); return false; }
    const was = store.edits; if (!store[what]()) { note(`trace: nothing to ${what}`, `Nothing to ${what}.`); return false; }
    if (sel) sel.vertex = null;                                                  // its points are others now
    refreshLayers(); note(`trace: ${what}: ${whatChanged(was, store.edits, what)}`); return true;
  }
  const TOOL_HINT = { pan: 'Drag to move the image.', edit: 'Click a shape to select it. Drag to move the image.', polygon: 'Click the corners. Enter finishes.', freehand: 'Drag to draw.' };
  /** a finger or a pen comes down on the outline of the selected shape: it changes the shape, else it moves the image */
  const onHandle = (target, at) => { api.reach(at.kind); const h = handleAt(slicePanelAt(target), [at.x, at.y]); return !!h && h.part !== 'inside'; };
  /** a new store with these edits, and what of them is saved. Undo starts here */
  function restock(edits, kept, rev) {
    store = new TraceStore(); store.rev = rev + 1; const now = new Map(), fresh = (e) => { if (!now.has(e)) now.set(e, { ...e, id: store.newId() }); return now.get(e); };
    store.addBase(...edits.map(fresh)); saved = { ...mark(), edits: new Set(kept.map(fresh)) };
  }
  const api = {
    get told() { return told; },
    get status() { return status; }, get rev() { return store.rev; }, get refreshes() { return refreshes; }, get canUndo() { return store.canUndo || !!(drawing && drawing.clicks) || asideNext('undo'); }, get canRedo() { return store.canRedo || asideNext('redo'); },
    set(o = {}) { const was = opt.on, tool = opt.tool; Object.assign(opt, o); if ('label' in o) opt.label = o.label ? sanitizeLabel(o.label, isClass) : null; if (drawing && (!opt.on || opt.tool !== tool)) cancel('tool changed: shape cancelled'); if (sel && (!opt.on || opt.tool !== 'edit')) sel = drag = null; else if (!sel && chosen && opt.on && opt.tool === 'edit' && tool !== 'edit' && store.shapeEdit(chosen)) select(chosen);
      if (opt.on !== was || (opt.on && opt.tool !== tool && opt.tool === 'edit')) { note(opt.on ? `trace: on (${opt.tool}) - ${opt.tool === 'edit' ? 'click a shape on its plane to select it; drag a point, drag the outline to add one, double-click or Delete removes one, drag with Shift to move the shape' : opt.tool === 'polygon' ? 'click to place points' : 'drag to outline a region'} on a 2-D panel; Esc cancels` : 'trace: off', TOOL_HINT[opt.on ? opt.tool : 'pan'], 'tool'); if (opt.on && !outlineLayer()) refreshLayers(); } return { ...opt }; },
    options: () => ({ ...opt }),
    /** true while a shape is drawn or dragged: the page must not go to another plane; the person is told why ('': not told) */
    hold,
    /** f: Python runs, and these keys wait with the shapes and the plane; null: it ended */
    wait(f, why = '') { busyKeys = f; waitWhy = why; },
    /** Space is held (pressed in the page around): a drag moves the image */
    hand: setHand, draftPress,
    /** the press that comes now moves the image, whatever the tool: Space, the middle button, or a finger after a pen */
    get moving() { return hand || lent; },
    /** what a finger does at a place of the image (touch-ui.js) */
    set fingers(f) { fingers = f; },
    touchOn(target, at) { const b = target && target.closest && target.closest('button, input, select, label'); return !fingers() || b || !slicePanelAt(target) ? null : busyKeys ? { pan: true, taps: false, own: true } : opt.on && opt.tool === 'edit' ? { pan: !at || !onHandle(target, at), taps: false, tap: true, own: true } : { pan: !opt.on, taps: opt.on && (opt.tool === 'polygon' || !!(drawing && drawing.clicks)), own: true }; },
    reach(kind) { const was = reach > 1; reach = kind === 'touch' ? 3 : kind === 'pen' ? 1.5 : 1; if (drawing && drawing.clicks && was !== reach > 1) placing(drawing.kind); },
    /** said once: a finger does not draw for a while after a pen */
    afterPen() { if (!penSaid) note(status, 'You use a pen, so a finger moves the image. It draws again a minute after the pen.', 'hint'); penSaid = true; },
    /** give up a stroke or a drag that began; points that were placed stay */
    drop() { if (drawing && !drawing.clicks) endDrawing(); drag = null; },
    undo() { renew++; return step('undo'); }, redo() { renew++; return step('redo'); },
    /** what just happened on the page is the next step for undo: { undo, redo }, or null when it no longer counts */
    aside(s) { aside = s && { ...s, store, place: place(), undone: false }; },
    thickness,
    clear() { cleared++; shifted = []; endWork(); for (const s of numbered()) numbers.gone(s.label, s.number); if (drawing) endDrawing(); select(null); setProps([]); found = null; hidden.clear(); drawnOn.clear(); store = new TraceStore(); saved = mark(); grid = null; bases.clear(); sets.clear(); merged = mergedSets(sets); known = new Map(); pinned.clear(); coming.clear(); mine.clear(); fromFile.clear(); left.clear(); away = null; own.clear(); kept = null; without.clear(); comingAsks = false; doc = Math.random().toString(36).slice(2, 10); refreshLayers(); note('trace: cleared; the next shape picks the label level from the zoom', 'Cleared. The next shape decides again how fine the labels are.'); },
    counts: (task = opt.task) => countLabels(inSets(editsOn()), task),
    info: () => ({ grid: grid && { level: grid.level, shape: grid.shape, vs: grid.vs, off: grid.off }, edits: store.edits.length, own: editsOn().length, beside: [...besides.values()].map(({ asset, role }) => ({ asset, role, edits: editsOn(asset).length })), doc, last, loaded: hasLoaded(), groups: cellsOn().length, drawing: !!drawing, placing: drawing && drawing.clicks ? drawing.pts.length : 0, low: !!drawing && drawing.down.y > innerHeight / 2, ready: !!(drawing && drawing.clicks && drawing.pts.length >= minVertices(kindNow(drawing))), byHand: reach > 1, linkNote, lastTry, rebuildLog }),
    bounds: (task = opt.task) => taskBounds(inSets(editsOn()), task),
    valueAt: (task, z, y, x) => renderBox(inSets(editsOn()), task, x, x + 1, y, y + 1, z, z + 1)[0],
    trace: (points, axis, spec = {}, o = {}) => addShape(points, axis, { task: opt.task, cls: opt.cls, mode: opt.mode, ...spec }, o),    // scripted shapes (global points); o: { kind, fill, ... }
    shapes: (on = null) => editsOn(on).filter((e) => e.shape).map((e) => ({ ...JSON.parse(JSON.stringify(e.shape)), task: e.task, ...(e.loaded ? { loaded: true } : {}), ...(e.fixed ? { fixed: e.fixed } : {}), ...(e.rings ? { rings: e.rings } : {}) })),
    standBeside, loadBeside, exportAll, sideLayers,
    // The grid keeps the source after its panel closes. Only section images have a file here.
    sectionFile: (asset) => besides.get(asset)?.z?.file,
    /** the image has another voxel size now (#269): shapes stay at their pixels, the grid and loaded documents take the new size. The caller
     *  has taken the trace layers out of the view and put the image back with its new size. */
    async rescale() {
      setProps([]); found = null; if (!grid) return; const was = grid; grid = await makeGrid(was.level, was.src); doc = Math.random().toString(36).slice(2, 10);
      const own = new Set(store.edits.filter(onOf).map((e) => e.loaded)); for (const [k, text] of bases) if (!own.has(k)) bases.set(k, rescaleLabels(text, was.vs, grid.vs, pixelAxes(grid)));
      if (store.edits.length) saved = { ...saved, stale: true }; pinned.clear(); refreshLayers();
    },
    /** shapes drawn here, and loaded shapes edited here, before a name was given get it as their author or editor (never the shapes
     *  of a file or link otherwise), and so do the comments written here under no name; how many stand under no name: unsigned() */
    unsigned: () => store.edits.filter((e) => (e.shape && (unnamed(e) || blank(recordsOf(e.shape)))) || (e.gone && blank(e.gone))).length,
    sign(name) {
      store.rewrite((e) => {
        if (e.gone) return { ...e, gone: rename(e.gone, mine, NO_NAME, name) };
        if (!e.shape) return e;
        const l = recordsOf(e.shape), records = rename(l, mine, NO_NAME, name), own = unnamed(e), talked = records.some((r, i) => r !== l[i]);
        return own || talked ? { ...e, shape: { ...e.shape, ...(own ? { author: name } : {}), ...(talked ? { records } : {}) } } : e;
      }); refreshLayers();
    },
    /** what people said about a shape (records of comments.ts), whether it was written here, and the comments of other files onto the shapes here (#462) */
    records: (id) => { const e = store.shapeEdit(id); return e ? recordsOf(e.shape) : NO_RECORDS; }, wrote: (id) => mine.has(id), addComments,
    fillPolylines: () => track(fillPolylines()), ngLines, exportJson,
    /** the highest number of each label that no shape on screen shows, for a link, a project file and a reload (numbers.ts) */
    numbers() {
      const there = inView(), all = [...numbered()]; for (const e of store.edits) if (e.loaded && e.shape) there.delete(e.shape.id); for (const q of all) if (!there.has(q.id)) numbers.gone(q.label, q.number);   // of a file, or its outline is gone: a link or a reload does not bring it
      return numbers.most(all.filter((q) => there.has(q.id)), true);
    },
    /** shapes are still being filled; settled(): until they are not */
    get busy() { return work.size > 0; }, settled, loadJson, loadFile,
    // take mark() before an export starts and give it to saved() once the file is out: what was drawn in between stays unsaved
    unsaved, mark: () => ({ ...mark(), without: [...coming.values(), ...onlyOutlines()].map(idOf) }),
    /** first: the file has only the labels of the first image; what is on others stays as it was saved before (#461) */
    saved(m) { saved = m; const file = store.edits.find((e) => e.loaded); for (const e of m.edits) if (e.cells && !e.loaded) e.cells.file = file ? fileOf(file) : doc; away = null; own.clear(); without.clear(); for (const id of m.without) without.add(id); fileNow(); heard(); },   // the person was asked about what is away, and about these (shell.js)
    /** goes up when the view that the tab keeps for a reload may have a text of a comment that was deleted since */
    get renew() { return renew; },
    /** how many shapes wait for the person's approval of their layer (#531). Not those that the person has saved without */
    get waiting() { awayNow(); return comingAsks ? toCome().filter((id) => !without.has(id)).length : 0; },
    /** how many shapes the redraw is to bring now: not those that wait for the approval, nor those that nothing brings (#531) */
    get coming() { awayNow(); return comingAsks ? 0 : toCome().length; },
    /** what the last file has and this page does not since a reload, in words, or null. all: also what is still to come */
    away(all = false) { const a = all ? awayAll() : awayNow(); return noneAway(a) ? null : awayText(a); },
    /** how many shapes the view shows as outlines that are not in the list, whatever the cause: a file made now would not have them (#580). Not those that
     *  away(true) counts, nor those that the person has saved without in this view. how: 'ask': they wait until the person allows the redraw; 'soon': the redraw brings them; 'lost': it failed;
     *  'stay': the page leaves them as outlines (of a label file, of a second document, or no shape can be made of them) */
    get notListed() {
      const a = awayAll(), said = new Set([...((a && a.shapes) || []), ...ownNow().waits]), all = new Map([...onlyOutlines(), ...coming.values()].map((x) => [idOf(x), x]).filter(([id]) => !said.has(id) && !without.has(id)));
      const stay = [...all.values()].every((x) => !coming.has(x.a.id) && (pinned.has(x.a.id) || foreign.has(x.m.doc)));
      return { shapes: all.size, how: stay ? 'stay' : comingAsks ? 'ask' : redrawing || (coming.size && tries < MAX_REBUILD_TRIES) || toDraw().length ? 'soon' : 'lost' };
    },
    /** the same in short ("shapes and comments"), or null. Not the shapes that wait (waiting) */
    awayKinds(all = false) { const a = all ? awayAll() : awayNow(); return (!noneAway(a) && awayKinds(a)) || null; },
    /** the comments as they were last saved, for a reload (KeptTalk of comments.ts). Those on the shapes of a file stay in that file, as the shapes do */
    savedTalk() {
      const of = [...left], changed = back ? back.changed.filter((id) => left.has(id)) : [], ids = new Set(); awayNow(); let gone = stillAway(away, [...saved.edits].filter((e) => e.shape && !e.loaded).map((e) => recordsOf(e.shape))) || NONE_AWAY;
      const files = [], labels = new Set(gone.labels || []);   // a file, its shapes included, does not come back (#254)
      for (const e of saved.edits) {
        if (e.loaded && e.shape) files.push(e.shape.id); else if ((e.loaded || e.cells) && heldByNone(e)) labels.add(fileOf(e));
        const l = e.shape ? recordsOf(e.shape) : NO_RECORDS; if (!l.length) continue; if (e.loaded) { gone = alsoAway(gone, l); continue; }
        const now = store.lastShape(e.shape.id), v = recordsForView(l, now ? recordsOf(now) : l); of.push([e.shape.id, v.records]); gone = { ...gone, earlier: [...new Set([...gone.earlier, ...v.earlier])] }; if (v.changed || loose.has(e)) changed.push(e.shape.id);
        for (const r of v.records) if (mine.has(r.id)) ids.add(r.id);
      }
      gone = withMissing({ ...gone, ...(labels.size ? { labels: [...labels] } : {}) }, files);
      const drawn = [...new Set([...[...saved.edits].filter((e) => e.shape && !e.loaded).map((e) => e.shape.id), ...own, ...[...coming.values()].map(idOf)])];   // what the reload brings back from the view (#531)
      return { asset: imageIds(), ...(usedImage() && usedImage() === imageIds() ? { held: true } : {}), of, changed, mine: [...ids, ...(back ? back.mine.filter((id) => mine.has(id) && !ids.has(id)) : [])], ...(drawn.length ? { own: drawn } : {}), away: noneAway(gone) ? null : gone };
    },
    // ---- unsaved work in the browser (#492, packages/app/src/drafts.ts): all that this module holds, as it is
    /** changes with everything that draft() gives */
    get draftMark() { return `${doc} ${store.rev} ${hideRev} ${changes()} ${!!saved.stale} ${missed} ${coming.size}`; },
    /** whether something is not saved, or is still being made: a shape that is filled, or a change */
    get draftNow() { return { asset: grid ? grid.asset : null, unsaved: !!grid && (changes() > 0 || !!saved.stale), making: making.length > 0 || refills > 0 }; },
    /** no shape in the list was changed since the page was loaded. As asLoaded, but one that is being made does not count: it waits for them (shapesOut) */
    get untouched() { const late = new Set([...saved.edits].filter((e) => loose.has(e)).map((e) => e.shape.id)), now = new Set(store.edits); return !saved.stale && store.edits.every((e) => isSaved(e) || (e.shape && late.has(e.shape.id))) && [...saved.edits].every((e) => now.has(e) || loose.has(e)); },
    /** the shapes as they are and as they were last saved; null when nothing is unsaved. A shape that is not finished is not in it */
    draft() {
      const n = changes(); if (!grid || !(n || saved.stale)) return null; awayNow();
      return { asset: grid.asset, count: Math.max(1, n), state: stateWith([...store.edits]) };
    },
    /** the shapes as they were last saved, for when this image opens again (#539); null: there are none. away: all of it, for a page that has the
     *  shapes no longer. state: null when only something that is away is left */
    parked() {
      const l = [...saved.edits]; awayNow(); const all = savedAway(), asset = grid ? grid.asset : imageIds(); if (!asset || (noneAway(all) && !(grid && l.length))) return null;
      return { asset, away: all, state: !grid || !(l.length || coming.size) ? null : stateWith(l) };
    },
    /** what was saved on this image and did not come back (parked().away): it is away like what a reload could not bring back, so the page says it,
     *  Save asks, and the next reload still knows (#539) */
    miss(a) { awayNow(); away = bothAway(away, a); missed++; heard(); },
    /** nobody changed anything since the page was loaded: what is not saved came with the view of a reload (#506) */
    get asLoaded() { const now = new Set(store.edits), late = new Set([...saved.edits].filter((e) => loose.has(e)).map((e) => e.shape.id)); return !drawing && !making.length && !saved.stale && store.edits.every((e) => isSaved(e) || (e.shape && late.has(e.shape.id))) && [...saved.edits].every((e) => now.has(e) || loose.has(e)); },
    /** The person changed something here since the view came up, or loaded a file: also when that is saved by now, and while a link is redrawn. What the
     *  link redraws does not count */
    get touched() { return !!drawing || making.length > 0 || refills > 0 || !!saved.stale || cleared > 0 || store.rev !== (drew.get(store) || 0); },
    /** another text after each thing that the person does here. Outlines that a link redraws leave it as it is */
    get did() { return `${cleared} ${store.rev - (drew.get(store) || 0)} ${making.length} ${refills} ${!!drawing}`; },
    /** the image on screen, as draft() names it; null while there is none */
    /** labels of this image can be shown here: it is on screen (also under the name that an opened image had before). used: the shapes here are on it */
    async isOf(asset, used = false) { if (asset && !layerOf(asset)) await readImages(); const src = imageSource(core.state()); if (!asset || madeOn(asset, src.ids.join('+')) || (!used && layerOf(asset))) return true; const f = (await openSource(src)).z.file; return !!(f && f.former && f.former.includes(asset)); },
    get asset() { return imageIds(); },
    get moved() { return shifted; },
    madeOn,
    /** the shapes of a draft take the place of those here. pin: outlines of a link that were not redrawn stay (after a reload); false: the person chose the draft.
     *  The image may answer late. What is here stays until then, and may(): are they still wanted? False, and nothing has changed, when they are not */
    async takeDraft(d, pin, may = () => true, madeFor = null) {   // madeFor: the image that it was made on
      const at = cleared, g = await makeGrid(d.level, imageSource(core.state(), d.asset || usedImage())); if (!may()) return false; if (at !== cleared) throw new Error('another image was opened meanwhile');
      if (String(g.shape) !== String(d.shape)) throw new Error('the image has another size now');
      for (const q of [...numbered(), ...linkItems({ any: true }).items.map(shapeOf)]) numbers.gone(q.label, q.number);   // of shapes that go, but may be in the saved file
      cleared++; const was = pin ? null : ownAway(awayNow(), true), before = was && { ...was, waiting: 0 }; endWork(); if (drawing) endDrawing(); select(null);   // also what goes on, as the redrawing of a link: it must not add to these shapes
      const rev = store.rev, moved = String(g.vs) !== String(d.vs); grid = g; restock(d.edits, d.saved, rev); shifted = movedSince(madeFor, g.asset); saved.stale = d.stale || moved;
      for (const b of d.beside || []) { const h = besides.get(b.asset); if (!h) besides.set(b.asset, besideGrid(b.role, b.asset, b.volume, b.place || null)); else if (h.z && (b.volume.level || 0) !== h.level) Object.assign(h, gridAt(h, b.volume.level || 0)); } const apartOf = new Set([...d.edits, ...d.saved].filter(onOf).map((e) => e.loaded));
      bases.clear(); for (const [k, text] of d.bases) { bases.set(k, moved && !apartOf.has(k) ? rescaleLabels(text, d.vs, g.vs, pixelAxes(g)) : text); nextBase = Math.max(nextBase, k + 1); }
      sets.clear(); for (const [set, list] of d.lists || []) sets.set(set, list); merged = mergedSets(sets, new Set(d.accepted)); known = new Map(d.known);   // whose set each shape is in (#453)
      numbers.take(d.numbers); hidden.clear(); for (const id of d.hidden) hidden.add(id); hideRev++; drawnOn.clear(); for (const [id, plane] of d.drawnOn) drawnOn.set(id, plane);
      mine.clear(); for (const id of d.mine) mine.add(id); fromFile.clear(); for (const [id, l] of d.fromFile) fromFile.set(id, l);
      left.clear(); own.clear(); without.clear(); coming.clear(); comingOn = null; tries = 0; comingAsks = false; const axes = Object.keys(outlineDims()), here = (a) => (String(axes) === String(d.axes) ? a : { ...a, points: a.points.map((p) => axes.map((n) => p[d.axes.indexOf(n)])) });
      for (const x of d.coming || []) { coming.set(x.a.id, x.role ? { a: x.a, m: x.m, role: x.role } : { a: here(x.a), m: x.m }); own.add(idOf(x)); if (x.records.length) left.set(idOf(x), x.records); }   // serve goes on with these
      asked = true; away = { ...NONE_AWAY, ...d.away }; away.sets += d.sets || 0; if (noneAway(away)) away = null;
      if (before) away = bothAway(away, fileHere(stillAway(before, d.saved.filter((e) => e.shape).map((e) => recordsOf(e.shape))), [...d.saved.flatMap((e) => (e.shape ? [e.shape.id] : e.removed || [])), ...[...coming.values()].map(idOf)], []));   // what was missing before still is, unless this work knew it (#539)
      // comments: written here, and as a file has them (the same lists as in the edits: the browser keeps that)
      const ours = new Set([...store.edits, ...saved.edits].filter((e) => e.shape).map((e) => 'trace-' + e.shape.id)); pinned.clear();
      if (pin) for (const a of (outlineLayer() || {}).annotations || []) if (/^trace-/.test(a.id || '') && !ours.has(a.id) && !coming.has(a.id)) pinned.add(a.id);
      doc = Math.random().toString(36).slice(2, 10); for (const x of coming.values()) { x.m = { ...x.m, doc }; x.a = { ...x.a, description: JSON.stringify(x.m) }; }   // of the same document: a reload finds them
      refreshLayers(new Set(), { asWas: pin }); return true;
    },
    /** back to the shapes as they were last saved */
    dropUnsaved() { cleared++; endWork(); if (drawing) endDrawing(); select(null); restock([...saved.edits], [...saved.edits], store.rev); refreshLayers(); note('trace: the unsaved work was discarded', 'Discarded. The shapes are as they were last saved.'); },
    /** for a reload (#483): the ids of the outlines in `layers` (of a view state) that belong to shapes of this page, and the outlines of the
     *  shapes as they were last saved; null when the layer of the outlines is gone. The one with the labels need not be there: the redraw makes it (#580) */
    savedOutlines(layers) {
      // a file's shapes are left out: they do not come back, and an outline without its shape in the list misleads (#254)
      const kept = editsOn(null, [...saved.edits]).filter((e) => drawable(e) && !e.loaded), old = layers.find((l) => l.name === OUTLINES), ids = new Set([...store.edits, ...saved.edits].filter((e) => e.shape).map((e) => 'trace-' + e.shape.id));
      if (kept.length && !(grid && old)) return null;
      const names = kept.length ? Object.keys(outlineDims(old)) : [], beside = layers.filter((l) => l.name.startsWith(SIDE)).map((l) => { const first = new Set(); return { name: l.name, outlines: [...besides.values()].filter((b) => SIDE + b.role === l.name).flatMap((b) => editsOn(b.asset, [...saved.edits]).filter((e) => drawable(e) && !e.loaded).map((e) => { const a = sideAnnotation(e, b); if (first.has(b)) return a; first.add(b); return { ...a, description: JSON.stringify({ ...JSON.parse(a.description), image: { role: b.role, volume: b.volume } }) }; })) }; });
      return { name: OUTLINES, ids, outlines: kept.map((e) => outlineAnnotation(e, names)), beside };
    },
    // shape editing (#147): the selection, and one edit of a shape (a ShapeOp of trace.ts: move / insert / delete a vertex,
    // translate, simplify (tol in label voxels), close / open; or { op: 'remove' }); each is one undo step
    select(id = null) { if (id !== null && !store.shapeEdit(id)) throw new Error(`no shape ${id} in this view`); select(id); return id; },
    /** what has a fill: shapes, the cut-outs among them, and labels of a file that no shape holds */
    filled() { let shapes = 0, n = 0, loose = 0; for (const e of store.edits) { if (e.shape && e.shape.fill) { shapes++; if (cuts(e.shape)) n++; } else if (heldByNone(e)) loose++; } return { shapes, cuts: n, loose }; },
    setFillShown(on, alpha) { setFillAlpha(on ? alpha : 0); if (besides.size) { hideRev++; sidesChanged(); } if (on === fillShown) return; fillShown = on; if (store.edits.some((e) => e.shape && cuts(e.shape))) refreshLayers(); },
    at: shapesAt,
    set naming(f) { naming = f; dashSoon(); },
    selection: () => (sel ? { id: sel.id, vertex: sel.vertex } : null),
    edit: (id, op) => (op && op.op === 'remove' && cellsEdit(id) ? (async () => removeCells(id))() : shapesOut() ? shapesBack().then(() => editShape(id, op)) : editShape(id, op)), deleteKey,
    // the regions list (#149): every shape with what the list shows, and whether its plane passes through the current position
    regions() {
      const pos = core.position(), gi = dimIdx(), historyOf = (e) => {                   // a shape of a file: its history (#451); a drawn one: by its author
        const s = e.shape, side = s.on ? { on: nameOfRole(besides.get(s.on).role) } : {}, run = runOf(s.params) && madeOf(runProvenance(s.params)), kept = run ? { kept: { by: s.author || NO_NAME, at: s.created || '' } } : {};   // found by a model, kept by its author (#450)
        if (!e.loaded) return run ? { history: { records: recordsOf(s).filter(isHistory), was: run, earlier: null, author: s.author, ...side, ...kept } } : {};
        const earlier = s.edited_by ? { by: s.edited_by, at: s.edited || '' } : null;   // an older file's edited_by is in its history
        const others = (copiesOf(s) || []).filter((x) => x.id !== s.id), whose = (x) => (x.id.endsWith('/' + x.same) ? x.id.slice(0, -x.same.length - 1) : x.id);   // whose labels have it too (#469)
        const outline = (x) => JSON.stringify([x.axis, x.index, x.kind, x.vertices]), also = others.map(whose), otherOutline = others.filter((x) => outline(x) !== outline(s)).map(whose);
        return { history: { records: recordsOf(s).filter(isHistory), was: e.was || null, earlier, author: s.author, ...side, ...(run && e.was && e.was.source === 'pseudo' && e.was.tool === 'allineate.run' ? kept : {}), ...(also.length ? { also, otherOutline } : {}) }, edited_by: undefined, edited: undefined };
      };
      const seen = new Set([...core.viewer.display.panels].filter((q) => q.sliceView && q.element).map((q) => sideOf(slicePanelAt(q.element))).filter(Boolean).map((b) => b.asset));   // the pictures on screen
      const list = store.edits.filter((e) => e.shape).map((e) => {
        const s = e.shape, here = s.on ? seen.has(s.on) && near(besides.get(s.on), s, pos[gi.z]) : !!grid && inSlab(pos[gi[s.axis]] ?? NaN, planeSlab(s.index, grid.off[AXIS_INDEX[s.axis]], factorAt(grid.f, s.axis)));
        return { id: s.id, kind: s.kind, ...(s.on ? { on: nameOfRole(besides.get(s.on).role), view: viewOf(besides.get(s.on)) } : {}), axis: s.axis, index: s.index, label: JSON.parse(JSON.stringify(s.label)), author: s.author, created: s.created, task: listOf(e.task), ...(merged.whose.has(e.task) ? { of: merged.whose.get(e.task) === MERGED ? '' : merged.whose.get(e.task) } : {}), cls: s.cls,
          color: outlineColor(s), hidden: hidden.has(s.id), closed: s.closed, fill: !!s.fill, here, plane: planeOf(s), planes: planesOf(s), drawnHere: drawnOn.has(s.id), ...(runOf(s.params) ? { run: true } : {}), saved: isSaved(e), chosen: s.id === chosen, mode: s.mode, ...(s.name ? { name: s.name } : {}), ...(s.number ? { number: s.number } : {}), ...(talkOf(s) || {}), ...sizeOf(s), ...(e.loaded ? { loaded: true } : {}), ...((x) => (x ? { fixed: x.why, keeps: x.keeps } : {}))(held(e)),
          ...(s.edited_by ? { edited_by: s.edited_by, edited: s.edited } : {}), ...historyOf(e) };
      });
      return [...list, ...making.map((d) => ({ id: d.id, kind: d.kind, ...(d.on ? { on: nameOfRole(besides.get(d.on).role) } : {}), axis: d.axis, index: null, plane: d.plane, planes: [d.plane, d.plane], drawnHere: true, label: d.label, number: d.number, author: d.author, created: d.created, task: d.spec.task, cls: d.spec.cls, color: outlineColor(d.spec), hidden: false, here: planeIn(d.panel, d.axis) === d.plane, saved: false, chosen: d.id === chosen, mode: d.spec.mode, filling: true }))];
    },
    /** hide or show several shapes at once; those that went meanwhile are passed over. One rebuild of the layers for all of them
     *  (a project file may hide up to 200,000 shapes, issue #253): the shapes there are looked up once, not searched for each id */
    setHiddenAll(ids, on) { const there = new Set(idsNow()); for (const id of ids) if (there.has(id)) { if (on) hidden.add(id); else hidden.delete(id); } hideRev++; refreshLayers(); return on; },
    setHidden(id, on) {                                                          // hide or show a shape in this view (outline and fill); not an edit
      if (!store.shapeEdit(id) && !cellsEdit(id)) throw new Error(`no shape ${id} in this view`);
      if (on === hidden.has(id)) return on; if (on) hidden.add(id); else hidden.delete(id); hideRev++; refreshLayers(); return on;
    },
    /** show only these shapes, or all of them (null) */
    showOnly(ids) { const keep = ids && new Set(ids); hidden.clear(); if (keep) for (const id of idsNow()) if (!keep.has(id)) hidden.add(id); hideRev++; refreshLayers(); },
    listen(f) { heard = f; },
    // what a model found and the person has not kept yet (Run, #450)
    propose, proposeCells, keep, discard, drawnOnto, groups,
    /** a result was taken off the image: what it proposed goes too */
    layerGone(name) { if (found && found.layers.includes(name)) { found = null; heard(); } },
    goToGroup(id) { const e = cellsEdit(id), at = e && cellsAt(e.cells); if (!at) throw new Error(`no group ${id} in this view`); return hold() ? null : toCells(at); },
    /** single shapes, then the group of many small objects (`objects`: how many) */
    proposals: () => [...props.map((p) => ({ id: p.id, label: JSON.parse(JSON.stringify(p.spec.label)), color: outlineColor(p.spec), area: p.area, holes: p.holes, cut: p.cut, plane: Math.floor(p.z), here: proposalShown(p), chosen: p.id === chosenProp })), ...(found ? [{ id: found.id, label: { source: 'list', list: CELLS, text: 'nuclei' }, color: '#4dd8ff', area: found.covered, holes: 0, cut: false, plane: found.planes[0], planes: found.planes, here: true, chosen: false, objects: found.n, name: cellsName({ cls: 2, n: found.n }), model: found.run.model }] : [])],
    chooseProposal(id) { chosenProp = props.some((p) => p.id === id) ? id : null; propRev++; if (chosenProp) pick(null); heard(); },
    goToProposal(id) { if (found && found.id === id) { if (!hold()) toCells(found); return; } const p = props.find((q) => q.id === id); if (!p || hold()) return; api.chooseProposal(id); const at = [0, 1].map((k) => { const v = p.points.map((q) => q[k]); return (Math.min(...v) + Math.max(...v)) / 2; }); core.moveTo({ z: p.z, y: at[0], x: at[1] }); },
    /** labeling blind: nothing that software found is on the image */
    hideProposals(on) { const was = propsHidden; propsHidden = !!on; propRev++; if (was !== propsHidden && cellsOn().length) refreshLayers(new Set(), { asWas: true }); },
    /** the list picked a shape: it is outlined on the image, and Edit selects it */
    choose(id) { if (!store.shapeEdit(id)) throw new Error(`no shape ${id} in this view`); if (opt.on && opt.tool === 'edit') select(id, null); else pick(id); return id; },
    goTo(id) {                                                                   // move the view to the shape's plane, centred on it
      const e = store.shapeEdit(id); if (!e || !grid) throw new Error(`no shape ${id} in this view`); if (hold()) return null;
      const b = e.shape.on && besides.get(e.shape.on); if (b && !b.place) { note('trace: that image is not on screen', `Show the ${nameOfRole(b.role)} in a view to see this shape.`); return null; }
      if (b && b.cut && !e.shape.plane) { note('trace: that shape is on another plane', `This shape lies on a straight plane of the ${nameOfRole(b.role)}, which is not shown here.`); return null; }
      const at = b && shapeCentre(e.shape, b.off, b.f), xy = b && onIt(b, [at.y - 0.5, at.x - 0.5], e.shape);
      const c = b ? { x: xy[0], y: xy[1], ...(b.cut && !near(b, e.shape) ? { z: Math.floor(deepOf(b, e.shape)) + 0.5 } : {}) } : { ...shapeCentre(e.shape, grid.off, grid.f), [e.shape.axis]: planeOf(e.shape) + 0.5 }; if (!core.moveTo(c)) throw new Error('the view cannot move there yet');
      return c;
    },
    /** the shapes of whole planes in pixels of the image (level 0), for drawing them over other images (#280); the same list until something changes */
    outlines() {
      const key = `${store.rev}|${hideRev}|${grid && grid.level}`; if (outlined.store === store && outlined.key === key) return outlined.list;
      const list = !grid ? [] : editsOn().filter((e) => e.shape && e.shape.axis === 'z' && !hidden.has(e.shape.id)).map(({ shape: s }) => ({ id: s.id, plane: s.index, closed: s.closed, color: outlineColor(s),
        points: s.vertices.map(([y, x]) => [(x + 0.5) * factorAt(grid.f, 'x') + grid.off[2], (y + 0.5) * factorAt(grid.f, 'y') + grid.off[1]]) }));
      outlined = { store, key, list }; return list;
    },
    // the shape's vertices in client coordinates of this frame, as shown on the panel under client point `at`; null when that
    // panel does not show the shape's plane
    screenPoints(id, at) {
      const e = store.shapeEdit(id), el = at && document.elementFromPoint(at[0], at[1]), panel = el && slicePanelAt(el);
      return e && panel && showsPlane(panel, e.shape) ? toClient(panel, e.shape) : null;
    },
  };
  window.addEventListener('pagehide', (e) => { try { if (window.parent !== window && window.parent.__frameGoes) window.parent.__frameGoes(e, api); } catch (x) { /* another origin above */ } });   // "Reload frame" (#568)
  return { api, serve, wake };
}
