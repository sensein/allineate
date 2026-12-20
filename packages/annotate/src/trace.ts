// Tracing (issue #21) with vector shapes bound to a plane (issue #145): the pure parts. No DOM, no Neuroglancer, no Pyodide.
//
// - Geometry: a pointer position on a 2-D cross-section panel -> Neuroglancer global coordinates (through the panel's own
//   inverse view matrix, so orientation, zoom and display dimensions are whatever Neuroglancer uses), the axis the panel
//   looks along, and global coordinates -> voxel coordinates of one pyramid level.
// - Shapes: open lines, click-placed polygons and freehand regions, each on one plane of the label grid; their outlines in
//   the view state and in shared links (shapeMeta / shapeFromMeta, outlinePoints).
// - TraceStore: the painted label volume as an ordered list of edits (shapes with their derived fill, blocks loaded from a
//   label document), with undo / redo as snapshots of that list (one step per shape). A chunk of the painted layer is rendered on request by
//   replaying the edits that touch it, so nothing dense is ever held for the whole volume.
//
// Conventions: label-grid voxel indices are local to the volume (0-based, axes z, y, x); a voxel's centre is at its integer
// index. Neuroglancer's global voxel k spans [k, k + 1), so level-l voxel i covers global [off + i f, off + (i + 1) f), f = 2^l.

export type Axis = 'z' | 'y' | 'x';
export type Vec3 = [number, number, number];

/** In-plane axes of a plane normal to `axis`, in z, y, x order: rows (a) then columns (b). */
export function inPlaneAxes(axis: Axis): [Axis, Axis] {
  return axis === 'z' ? ['y', 'x'] : axis === 'y' ? ['z', 'x'] : ['z', 'y'];
}
export const AXIS_INDEX: Record<Axis, 0 | 1 | 2> = { z: 0, y: 1, x: 2 };

/**
 * Panel pixel offset from the viewport centre (CSS pixels, y down) -> display coordinates, through the slice view's inverse
 * view matrix (column-major mat4, as Neuroglancer stores it).
 */
export function viewportToDisplay(invView: ArrayLike<number>, dx: number, dy: number): Vec3 {
  const m = (i: number) => invView[i] ?? 0;
  return [m(0) * dx + m(4) * dy + m(12), m(1) * dx + m(5) * dy + m(13), m(2) * dx + m(6) * dy + m(14)];
}

/** Display coordinates -> a full global position (dimensions not displayed keep their current value). */
export function displayToGlobal(display: ArrayLike<number>, position: ArrayLike<number>, displayIdx: ArrayLike<number>): number[] {
  const g = Array.from(position);
  for (let i = 0; i < Math.min(3, displayIdx.length); i++) {
    const d = displayIdx[i];
    if (d !== undefined && d >= 0) g[d] = display[i] ?? 0;
  }
  return g;
}

/**
 * The global axis a panel looks along, from its viewport normal (display coordinates) and the names of the displayed
 * dimensions. null when the panel is oblique (no axis within `tol` of the normal) or the axis is not x, y or z.
 */
export function planeAxis(normal: ArrayLike<number>, displayIdx: ArrayLike<number>, names: readonly string[], tol = 1e-3): Axis | null {
  let best = -1;
  let bestAbs = 0;
  let norm = 0;
  for (let i = 0; i < 3; i++) {
    const v = normal[i] ?? 0;
    norm += v * v;
    if (Math.abs(v) > bestAbs) {
      bestAbs = Math.abs(v);
      best = i;
    }
  }
  if (best < 0 || Math.abs(bestAbs / Math.sqrt(norm) - 1) > tol) return null;
  const name = names[displayIdx[best] ?? -1];
  return name === 'x' || name === 'y' || name === 'z' ? name : null;
}

/** Global level-0 coordinate -> continuous voxel coordinate of level `f` = 2^level (voxel centres at integers). */
export const toLevelCoord = (g: number, off: number, f: number): number => (g - off) / f - 0.5;
/** Global level-0 coordinate -> index of the level voxel that contains it. */
export const toLevelIndex = (g: number, off: number, f: number): number => Math.floor((g - off) / f);
/** Level voxel coordinate -> global level-0 coordinate (inverse of toLevelCoord). */
export const fromLevelCoord = (v: number, off: number, f: number): number => (v + 0.5) * f + off;

/**
 * The slab of global level-0 coordinates that level voxel `index` covers along its axis, as its centre `plane` and half-thickness
 * `half`: the painted layer shows that voxel for every position g with plane - half <= g < plane + half (toLevelIndex(g) === index),
 * so an outline drawn at `plane` is shown exactly there (issue #146; the outline layer's shader applies inSlab).
 */
export const planeSlab = (index: number, off: number, f: number): { plane: number; half: number } => ({
  plane: fromLevelCoord(index, off, f),
  half: f / 2,
});
/** Whether global coordinate g is inside a slab (half-open, as the label voxel itself). */
export const inSlab = (g: number, { plane, half }: { plane: number; half: number }): boolean => g - plane >= -half && g - plane < half;

/**
 * Neuroglancer source transform that puts a level-`f` volume whose voxel_offset was rounded (round(off / f), per axis) at its
 * exact place: the fractional rest of off / f, in level voxels, as a translation. `off` (z, y, x) is the image's level-0 voxel
 * translation and `spUm` (z, y, x) the level's voxel size in micrometres (the resolution the layer's info declares).
 * null when every offset is a whole number of level voxels (e.g. the stitched virtual slab).
 */
export function fractionalTransform(
  off: ArrayLike<number>,
  f: number,
  spUm: ArrayLike<number>,
): { outputDimensions: Record<string, [number, string]>; matrix: number[][] } | null {
  const fr = [2, 1, 0].map((a) => {
    const q = (off[a] ?? 0) / f;
    return q - Math.round(q);
  });
  if (fr.every((v) => Math.abs(v) < 1e-9)) return null;
  const m = (a: number): [number, string] => [(spUm[a] ?? 1) * 1e-6, 'm'];
  return {
    outputDimensions: { x: m(2), y: m(1), z: m(0) },
    matrix: [
      [1, 0, 0, fr[0]!],
      [0, 1, 0, fr[1]!],
      [0, 0, 1, fr[2]!],
    ],
  };
}

/**
 * Whether an outline's stored description (from a shared link) may be filled: its task and class must be ones tracing can
 * paint, its mode add or subtract, and it must not come from a loaded label document (those were never rasterized by the
 * viewer; their voxels travel in the exported JSON, not in links). Returns the reason to skip it, or null.
 */
export function outlineSkipReason(
  m: { task?: unknown; cls?: unknown; mode?: unknown; loaded?: unknown },
  tasks: Record<string, readonly number[]>,
): string | null {
  if (m.loaded) return 'loaded from a label file';
  if (typeof m.task !== 'string' || !Object.prototype.hasOwnProperty.call(tasks, m.task)) return 'unknown label set';
  if (typeof m.cls !== 'number' || !tasks[m.task]!.includes(m.cls)) return 'class not allowed in its label set';
  if (m.mode !== 'add' && m.mode !== 'subtract') return 'unknown stroke mode';
  return null;
}

/**
 * Global points (one per pointer sample, each with x, y, z at `dimIdx`) on a plane normal to `axis` -> the plane index and
 * the polygon vertices [a, b] in level voxel coordinates. Consecutive duplicates (same voxel position) are dropped.
 */
export function pathToPlane(
  points: readonly ArrayLike<number>[],
  axis: Axis,
  dimIdx: Record<Axis, number>,
  off: Vec3,
  f: number,
): { index: number; vertices: [number, number][] } {
  if (!points.length) return { index: 0, vertices: [] };
  const [pa, pb] = inPlaneAxes(axis);
  const ga = (p: ArrayLike<number>, ax: Axis) => p[dimIdx[ax]] ?? 0;
  const index = toLevelIndex(ga(points[0]!, axis), off[AXIS_INDEX[axis]], f);
  const vertices: [number, number][] = [];
  for (const p of points) {
    const v: [number, number] = [toLevelCoord(ga(p, pa), off[AXIS_INDEX[pa]], f), toLevelCoord(ga(p, pb), off[AXIS_INDEX[pb]], f)];
    const last = vertices[vertices.length - 1];
    if (!last || Math.abs(last[0] - v[0]) > 1e-6 || Math.abs(last[1] - v[1]) > 1e-6) vertices.push(v);
  }
  return { index, vertices };
}

/** Which of x, y, z is constant (within `tol` level-0 voxels) over all points: the plane of an outline drawn in 3-D. */
export function constantAxis(points: readonly ArrayLike<number>[], dimIdx: Record<Axis, number>, tol = 0.5): Axis | null {
  if (points.length < 3) return null;
  for (const ax of ['z', 'y', 'x'] as Axis[]) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of points) {
      const v = p[dimIdx[ax]] ?? 0;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    if (hi - lo <= tol) return ax;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------- label store

// ---------------------------------------------------------------------------------------------------- vector shapes (#145)
//
// An annotation is a vector shape bound to one plane of the label grid: the axis it is normal to, the plane index along that
// axis and the pyramid level of the grid. The vertices are the source of truth; a closed shape with fill on is rasterized into
// the painted label volume (its edit carries the derived mask), an open line never is.

/** line: open polyline (freehand drag or click-placed); polygon: closed, click-placed vertices; freehand: closed, dragged. */
export type ShapeKind = 'line' | 'polygon' | 'freehand';
export const SHAPE_KINDS: readonly ShapeKind[] = ['line', 'polygon', 'freehand'];
export const isClosedKind = (k: ShapeKind): boolean => k !== 'line';
/** The fewest vertices a shape of this kind needs. */
export const minVertices = (k: ShapeKind): number => (isClosedKind(k) ? 3 : 2);

/**
 * What a shape is labelled as. `source` says where the label came from (#148 adds ontology terms and free text; for now every
 * label comes from a list: the class palette of a label set). `class` links the label to a segmentation class id, which drives
 * the fill colour and the voxel value; `text` is what a person sees.
 */
export interface ShapeLabel {
  source: 'list' | 'ontology' | 'text';
  text: string;
  list?: string;
  class?: number;
  term?: string;
  iri?: string;
  ontology?: string;
  version?: string;
}
/** The label of class `cls` from the palette (list) of label set `task`. */
export const listLabel = (task: string, cls: number, name: string): ShapeLabel => ({ source: 'list', list: task, text: name, class: cls });

const LABEL_SOURCES: readonly ShapeLabel['source'][] = ['list', 'ontology', 'text'];
const LABEL_MAX = 256;
const IRI_MAX = 2048;
const isClassId = (c: unknown): c is number => typeof c === 'number' && Number.isInteger(c) && c > 0 && c < 256;

/**
 * A label from outside (a shared link, a pasted description) as the label schema accepts it, or null: `source` one of list,
 * ontology, text; a non-empty `text`; string `list` / `term` / `ontology` / `version` (at most 256 characters) and `iri` (at
 * most 2048); `list` required for a list label and `term` for an ontology one; `class` a class id (`isClass`, by default any
 * id 1..255). Unknown keys are dropped.
 */
export function sanitizeLabel(lab: unknown, isClass: (c: number) => boolean = () => true): ShapeLabel | null {
  if (!lab || typeof lab !== 'object' || Array.isArray(lab)) return null;
  const l = lab as Record<string, unknown>;
  const str = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max;
  if (!LABEL_SOURCES.includes(l.source as ShapeLabel['source']) || !str(l.text, LABEL_MAX)) return null;
  const out: ShapeLabel = { source: l.source as ShapeLabel['source'], text: l.text as string };
  for (const k of ['list', 'term', 'ontology', 'version', 'iri'] as const) {
    if (l[k] === undefined) continue;
    if (!str(l[k], k === 'iri' ? IRI_MAX : LABEL_MAX)) return null;
    out[k] = l[k] as string;
  }
  if (l.class !== undefined) {
    if (!isClassId(l.class) || !isClass(l.class)) return null;
    out.class = l.class;
  }
  if (out.source === 'list' && !out.list) return null;
  if (out.source === 'ontology' && !out.term) return null;
  return out;
}

/** The label a shape gets when it has none (or an invalid one): its class from label set `task`'s list, else free text. */
export const fallbackLabel = (task: string, cls: number, name: string): ShapeLabel =>
  task ? listLabel(task, cls, name) : { source: 'text', text: name || String(cls), class: cls };

export interface Shape {
  /** stable id (kept through export / import and shared links) */
  id: string;
  kind: ShapeKind;
  closed: boolean;
  /** closed shapes only: whether the shape is rasterized into the label volume */
  fill: boolean;
  /** a filled shape paints its class (add) or erases (subtract) */
  mode: 'add' | 'subtract';
  cls: number;
  label: ShapeLabel;
  axis: Axis;
  /** plane index along `axis`, in voxels of the label level */
  index: number;
  level: number;
  /** [a, b] in label-level voxel coordinates of the two in-plane axes (inPlaneAxes(axis)) */
  vertices: [number, number][];
  author: string;
  /** ISO 8601 date-time */
  created: string;
  params?: Record<string, unknown>;
}

/** A new shape id: 's' and 10 base-36 characters (random; unique enough within one label document). */
export function shapeId(rand: () => number = Math.random): string {
  let s = 's';
  for (let i = 0; i < 10; i++) s += Math.floor(rand() * 36).toString(36);
  return s;
}

/** Vertices rounded to `grid` voxel (as ng.trace.outline does for filled outlines), consecutive repeats dropped. */
export function roundVertices(vertices: readonly (readonly [number, number])[], grid = 0.1): [number, number][] {
  const out: [number, number][] = [];
  const r = (v: number) => Math.round(Math.round(v / grid) * grid * 1e4) / 1e4;
  for (const [a, b] of vertices) {
    const v: [number, number] = [r(a), r(b)];
    const last = out[out.length - 1];
    if (!last || last[0] !== v[0] || last[1] !== v[1]) out.push(v);
  }
  return out;
}

/** Ramer-Douglas-Peucker on an open path: drops points closer than `tol` to the chord (same units as the points). */
export function simplifyOpen(points: readonly (readonly [number, number])[], tol: number): [number, number][] {
  const p = points.map(([a, b]) => [a, b] as [number, number]);
  if (!(tol > 0) || p.length < 3) return p;
  const keep = new Uint8Array(p.length);
  keep[0] = keep[p.length - 1] = 1;
  const stack: [number, number][] = [[0, p.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    if (j <= i + 1) continue;
    const [ia, ib] = p[i]!;
    const da = p[j]![0] - ia;
    const db = p[j]![1] - ib;
    const L = Math.hypot(da, db);
    let best = -1;
    let bestD = -1;
    for (let k = i + 1; k < j; k++) {
      const sa = p[k]![0] - ia;
      const sb = p[k]![1] - ib;
      const d = L > 0 ? Math.abs(sa * db - sb * da) / L : Math.hypot(sa, sb);
      if (d > bestD) {
        bestD = d;
        best = k;
      }
    }
    if (bestD > tol) {
      keep[best] = 1;
      stack.push([i, best], [best, j]);
    }
  }
  return p.filter((_, k) => keep[k]);
}

/**
 * What a key does while vertices are being placed by clicks: Enter finishes (when there are enough vertices), Escape cancels,
 * Backspace removes the last vertex (cancels when none would be left). null: the key is not ours.
 */
export function draftKey(key: string, kind: ShapeKind, vertices: number): 'finish' | 'cancel' | 'pop' | 'short' | null {
  if (key === 'Escape') return 'cancel';
  if (key === 'Enter') return vertices >= minVertices(kind) ? 'finish' : 'short';
  if (key === 'Backspace') return vertices > 1 ? 'pop' : 'cancel';
  return null;
}

/**
 * The description a shape's outline annotation carries in the view state (and so in shared links), from which a link rebuilds the
 * shape: everything but the vertices, which are the annotation's points.
 */
export function shapeMeta(s: Shape): Record<string, unknown> {
  return {
    sid: s.id,
    kind: s.kind,
    fill: s.fill ? 1 : 0,
    axis: s.axis,
    index: s.index,
    cls: s.cls,
    mode: s.mode,
    label: s.label,
    author: s.author,
    created: s.created,
    ...(s.params ? { params: s.params } : {}),
  };
}

/**
 * A shape description from a link (shapeMeta, or an older outline that had only task, cls and mode: a filled freehand region),
 * with defaults for what it lacks. `name` gives a class's display name for a derived label; `isClass` says which class ids
 * exist. A label the label schema would refuse (see sanitizeLabel) is replaced by the derived one, so export never fails on it.
 */
export function shapeFromMeta(
  m: Record<string, unknown>,
  name: (cls: number) => string,
  isClass: (cls: number) => boolean = () => true,
): Omit<Shape, 'axis' | 'index' | 'level' | 'vertices'> & { axis: Axis | null; index: number | null } {
  const kind: ShapeKind = SHAPE_KINDS.includes(m.kind as ShapeKind) ? (m.kind as ShapeKind) : 'freehand';
  const closed = isClosedKind(kind);
  const cls = typeof m.cls === 'number' ? m.cls : 0;
  const task = typeof m.task === 'string' ? m.task : '';
  const label: ShapeLabel = sanitizeLabel(m.label, isClass) ?? fallbackLabel(task, cls, name(cls));
  const axis = m.axis === 'x' || m.axis === 'y' || m.axis === 'z' ? m.axis : null;
  return {
    id: typeof m.sid === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(m.sid) ? m.sid : '',
    kind,
    closed,
    fill: closed && m.fill !== 0,
    mode: m.mode === 'subtract' ? 'subtract' : 'add',
    cls,
    label,
    axis,
    index: typeof m.index === 'number' && Number.isInteger(m.index) ? m.index : null,
    author: typeof m.author === 'string' ? m.author.slice(0, LABEL_MAX) : '',
    created: typeof m.created === 'string' ? m.created.slice(0, 64) : '',
    ...(m.params && typeof m.params === 'object' && !Array.isArray(m.params)
      ? { params: { ...(m.params as Record<string, unknown>) } }
      : {}),
  };
}

/**
 * Index of each of x, y, z among an annotation layer's own dimensions (its source's output dimension names, in order). An
 * outline's points are stored in that order, and the outline shader's axis is an index into it, so both follow the axis by
 * name: a later change of the global dimension order does not move them. null if a name is missing.
 */
export function axisIndices(names: readonly string[]): Record<Axis, number> | null {
  const d = { x: names.indexOf('x'), y: names.indexOf('y'), z: names.indexOf('z') };
  return d.x >= 0 && d.y >= 0 && d.z >= 0 ? d : null;
}

/**
 * A shape's outline as annotation points in a layer's dimension order: each vertex at its plane, in global level-0 coordinates
 * (fromLevelCoord), closed shapes ending on their first vertex. `rest(k)` gives the coordinate of a dimension that is not x, y or z.
 */
export function outlinePoints(
  s: Pick<Shape, 'axis' | 'index' | 'vertices' | 'closed'>,
  names: readonly string[],
  off: Vec3,
  f: number,
  rest: (k: string) => number,
): number[][] {
  const [pa, pb] = inPlaneAxes(s.axis);
  const at = (ax: Axis, v: number) => fromLevelCoord(v, off[AXIS_INDEX[ax]], f);
  const vs = s.closed && s.vertices.length ? [...s.vertices, s.vertices[0]!] : s.vertices;
  return vs.map(([a, b]) => names.map((k) => (k === s.axis ? at(s.axis, s.index) : k === pa ? at(pa, a) : k === pb ? at(pb, b) : rest(k))));
}

/**
 * One edit of the painted volume: a box (z0, y0, x0, size nz, ny, nx; local voxels of the store level) and its voxels
 * `data` (C order, x fastest). Where data != 0 the edit writes `fill` (a class id; 0 erases), or, when fill is null,
 * the data value itself (a block loaded from a label document). A shape without fill (an open line, or a closed shape with
 * fill off) is an edit with an empty box.
 */
export interface Edit {
  id: number;
  task: string;
  box: [number, number, number, number, number, number]; // z0, y0, x0, nz, ny, nx
  data: Uint8Array;
  fill: number | null;
  /** the vector shape (the source of truth); data holds its fill, when it has one */
  shape?: Shape;
  /** blocks from a loaded document: the provenance record of their voxels */
  prov?: Record<string, unknown>;
  /** edits that came from a loaded label document (the id of that document in the session) */
  loaded?: number;
}

/** A plane mask of a shape: h x w (rows a, columns b) at in-plane offset (a0, b0). */
export interface PlaneMask {
  a0: number;
  b0: number;
  h: number;
  w: number;
  mask: Uint8Array;
}

/** A shape -> an edit: with its fill (mask on the shape's plane) when it is closed with fill on, otherwise an empty box. */
export function shapeEdit(id: number, task: string, shape: Shape, raster: PlaneMask | null): Edit {
  if (!raster || !shape.closed || !shape.fill) return { id, task, box: [0, 0, 0, 0, 0, 0], data: new Uint8Array(0), fill: null, shape };
  const { a0, b0, h, w, mask } = raster;
  if (mask.length !== h * w) throw new RangeError(`mask has ${mask.length} values, expected ${h} x ${w}`);
  const index = shape.index;
  // the plane mask is already C order for every axis: (1, h, w) for z, (h, 1, w) for y, (h, w, 1) for x
  const box: Edit['box'] =
    shape.axis === 'z' ? [index, a0, b0, 1, h, w] : shape.axis === 'y' ? [a0, index, b0, h, 1, w] : [a0, b0, index, h, w, 1];
  return { id, task, box, data: mask, fill: shape.mode === 'add' ? shape.cls : 0, shape };
}

/** A filled freehand outline (the first tracing slice's stroke) -> an edit; shapeEdit with defaults for the shape's other fields. */
export function strokeEdit(
  id: number,
  task: string,
  mode: 'add' | 'subtract',
  cls: number,
  axis: Axis,
  index: number,
  a0: number,
  b0: number,
  h: number,
  w: number,
  mask: Uint8Array,
  vertices: [number, number][],
  params?: Record<string, unknown>,
): Edit {
  const shape: Shape = {
    id: 's' + id,
    kind: 'freehand',
    closed: true,
    fill: true,
    mode,
    cls,
    label: listLabel(task, cls, String(cls)),
    axis,
    index,
    level: 0,
    vertices,
    author: '',
    created: '',
    ...(params ? { params } : {}),
  };
  return shapeEdit(id, task, shape, { a0, b0, h, w, mask });
}

const intersect = (a0: number, a1: number, b0: number, b1: number): [number, number] => [Math.max(a0, b0), Math.min(a1, b1)];

/** Painted values of `task` over [x0, x1) x [y0, y1) x [z0, z1) (local voxels), x fastest, replaying `edits` in order. */
export function renderBox(
  edits: readonly Edit[],
  task: string,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
): Uint32Array {
  const W = x1 - x0;
  const H = y1 - y0;
  const out = new Uint32Array(Math.max(0, W * H * (z1 - z0)));
  for (const e of edits) {
    if (e.task !== task) continue;
    const [ez, ey, ex, nz, ny, nx] = e.box;
    const [zs, ze] = intersect(z0, z1, ez, ez + nz);
    const [ys, ye] = intersect(y0, y1, ey, ey + ny);
    const [xs, xe] = intersect(x0, x1, ex, ex + nx);
    if (zs >= ze || ys >= ye || xs >= xe) continue;
    for (let z = zs; z < ze; z++)
      for (let y = ys; y < ye; y++) {
        let o = ((z - z0) * H + (y - y0)) * W + (xs - x0);
        let q = ((z - ez) * ny + (y - ey)) * nx + (xs - ex);
        for (let x = xs; x < xe; x++, o++, q++) {
          const v = e.data[q]!;
          if (v) out[o] = e.fill === null ? v : e.fill;
        }
      }
  }
  return out;
}

/** Bounding box [z0, y0, x0, z1, y1, x1] of all edits of `task`, or null. */
export function taskBounds(edits: readonly Edit[], task: string): [number, number, number, number, number, number] | null {
  let b: [number, number, number, number, number, number] | null = null;
  for (const e of edits) {
    if (e.task !== task || !e.data.length) continue;
    const [z, y, x, nz, ny, nx] = e.box;
    b = b
      ? [Math.min(b[0], z), Math.min(b[1], y), Math.min(b[2], x), Math.max(b[3], z + nz), Math.max(b[4], y + ny), Math.max(b[5], x + nx)]
      : [z, y, x, z + nz, y + ny, x + nx];
  }
  return b;
}

/** Voxel count per label value of `task` (rendered plane by plane, so it never needs a dense 3-D box). */
export function countLabels(edits: readonly Edit[], task: string): Record<number, number> {
  const b = taskBounds(edits, task);
  const out: Record<number, number> = {};
  if (!b) return out;
  for (let z = b[0]; z < b[3]; z++) {
    const plane = renderBox(edits, task, b[2], b[5], b[1], b[4], z, z + 1);
    for (const v of plane) if (v) out[v] = (out[v] ?? 0) + 1;
  }
  return out;
}

/**
 * Voxels whose value `edit` would change if it were added after `edits`: a stroke's voxels that really get painted or erased,
 * not the voxels inside its outline (an erase over unpainted voxels, or an add over voxels that already hold its class, changes
 * nothing there). Renders the edit's box in slabs of about a million voxels, so it never holds more than that.
 */
export function changedVoxels(edits: readonly Edit[], edit: Edit): number {
  const [z0, y0, x0, nz, ny, nx] = edit.box;
  const plane = ny * nx;
  const CHUNK = 1 << 20;
  const bz = Math.max(1, Math.floor(CHUNK / Math.max(1, plane)));
  const by = plane > CHUNK ? Math.max(1, Math.floor(CHUNK / Math.max(1, nx))) : ny;
  let n = 0;
  for (let z = 0; z < nz; z += bz) {
    const zb = Math.min(bz, nz - z);
    for (let y = 0; y < ny; y += by) {
      const yb = Math.min(by, ny - y);
      const before = renderBox(edits, edit.task, x0, x0 + nx, y0 + y, y0 + y + yb, z0 + z, z0 + z + zb);
      let o = 0;
      for (let zz = z; zz < z + zb; zz++)
        for (let yy = y; yy < y + yb; yy++) {
          let q = (zz * ny + yy) * nx;
          for (let x = 0; x < nx; x++, o++, q++) {
            const v = edit.data[q]!;
            if (v && before[o] !== (edit.fill === null ? v : edit.fill)) n++;
          }
        }
    }
  }
  return n;
}

/** The painted volume: an ordered list of edits with undo / redo (snapshots of the list; edits are shared, never copied). */
export class TraceStore {
  private history: Edit[][] = [[]];
  private at = 0;
  private nextId = 1;
  /** revision counter: changes on every edit, undo, redo (layer URLs carry it so Neuroglancer refetches) */
  rev = 0;

  get edits(): readonly Edit[] {
    return this.history[this.at]!;
  }
  /** the vector shapes, in drawing order */
  get shapes(): Shape[] {
    return this.edits.flatMap((e) => (e.shape ? [e.shape] : []));
  }
  newId(): number {
    return this.nextId++;
  }
  private commit(next: Edit[]): void {
    this.history = this.history.slice(0, this.at + 1);
    this.history.push(next);
    this.at = this.history.length - 1;
    this.rev++;
  }
  add(...edits: Edit[]): void {
    if (edits.length) this.commit([...this.edits, ...edits]);
  }
  clear(task?: string): void {
    const keep = task === undefined ? [] : this.edits.filter((e) => e.task !== task);
    if (keep.length !== this.edits.length) this.commit(keep);
  }
  get canUndo(): boolean {
    return this.at > 0;
  }
  get canRedo(): boolean {
    return this.at < this.history.length - 1;
  }
  undo(): boolean {
    if (!this.canUndo) return false;
    this.at--;
    this.rev++;
    return true;
  }
  redo(): boolean {
    if (!this.canRedo) return false;
    this.at++;
    this.rev++;
    return true;
  }
  tasks(): string[] {
    return [...new Set(this.edits.map((e) => e.task))];
  }
  render(task: string, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Uint32Array {
    return renderBox(this.edits, task, x0, x1, y0, y1, z0, z1);
  }
  counts(task: string): Record<number, number> {
    return countLabels(this.edits, task);
  }
}
