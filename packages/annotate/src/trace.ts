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

import { paintRuns, type Cells } from './cells.js';
import type { Rec } from './records.js';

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
  const d = displayIdx[best] ?? -1;
  let name = d >= 0 ? names[d] : undefined;
  if (d < 0) {
    // only two axes are displayed (sections shown one at a time): the panel looks along the one of x, y, z that is not
    const rest = names.filter((n, i) => /^[xyz]$/.test(n) && !Array.from(displayIdx).includes(i));
    if (rest.length === 1) name = rest[0];
  }
  return name === 'x' || name === 'y' || name === 'z' ? name : null;
}

/** How many level-0 voxels one voxel of a level spans: one number, or one per axis (z, y, x) for a stack whose planes are never
 * averaged with each other (docs/design/DATA-SOURCES.md). */
export type Factor = number | Vec3;
/** The factor along one axis. */
export const factorAt = (f: Factor, axis: Axis): number => (typeof f === 'number' ? f : f[AXIS_INDEX[axis]]);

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
  f: Factor,
  spUm: ArrayLike<number>,
): { outputDimensions: Record<string, [number, string]>; matrix: number[][] } | null {
  const fr = [2, 1, 0].map((a) => {
    const q = (off[a] ?? 0) / (typeof f === 'number' ? f : f[a]!);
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
 * What the label sets of a file are, from their names and tasks. A merged file (docs/labels/SCHEMA.md, "Label set names in merged
 * documents"; issue #453) has one set for each person, `regions__alice`, one that the merge computed, `regions__candidate`, and one that a
 * reviewer accepted, `regions`. All painted over each other hide the image, so of each list the best one is painted at first: the accepted
 * one, else the computed one. `quiet` are the others, and what the merge derived for a list that no person labeled. `accepted` names the
 * sets with an accepted record; a set `regions` without one does not take the place of the computed one.
 */
export function mergedSets(
  sets: ReadonlyMap<string, string>,
  accepted: ReadonlySet<string> = new Set(),
): { whose: Map<string, string>; people: string[]; quiet: Set<string>; accepted: ReadonlySet<string> } {
  const whose = new Map<string, string>();
  for (const [name, task] of sets)
    if (name.length > task.length + 2 && name.startsWith(`${task}__`)) whose.set(name, name.slice(task.length + 2));
  const by = [...whose].filter(([, who]) => who !== MERGED);
  const labeled = new Set(by.map(([name]) => sets.get(name)));
  const quiet = [...whose].filter(([name, who]) => {
    const list = sets.get(name)!;
    return accepted.has(list) || (who === MERGED ? by.length > 0 && !labeled.has(list) : sets.has(`${list}__${MERGED}`));
  });
  return {
    whose,
    people: [...new Set(by.map(([, who]) => who))].sort(),
    quiet: new Set(quiet.map(([name]) => name)),
    accepted,
  };
}
/** in place of a person's name: the set that a merge computed (allineate.merge CANDIDATE) */
export const MERGED = 'candidate';
/** in place of a person's name: the set of the shapes that were drawn in a merged file under no name that a set can have (personSet) */
export const NEW = 'new';

/**
 * Names that the records of a merged file give for its people (`params.identity`, SCHEMA.md "Names in merged documents"): lower-case
 * name -> id. Left out: a name that two people have, and the names in a set that holds the work of several.
 */
export function peopleNames(
  records: Iterable<{ task: string; prov?: { source?: unknown; params?: { identity?: unknown } | null } | null }>,
  whose: ReadonlyMap<string, string>,
): Map<string, string> {
  const shown = new Map<string, Set<string>>();
  const noted = new Map<string, Set<string>>();
  for (const { task, prov } of records) {
    const id = whose.get(task);
    const who = prov?.source === 'human' ? (prov.params?.identity as Record<string, unknown> | null | undefined) : null;
    if (id === undefined || id === MERGED || !who || typeof who !== 'object') continue;
    for (const [names, name] of [
      [shown, who.display_name],
      [noted, who.annotator],
    ] as const)
      // prettier-ignore
      if (typeof name === 'string' && name.trim()) names.set(id, (names.get(id) ?? new Set()).add(name.trim().toLowerCase()));
  }
  const out = new Map<string, string | null>();
  for (const names of [shown, noted])
    for (const [id, of] of names) if (of.size === 1) for (const n of of) out.set(n, !out.has(n) || out.get(n) === id ? id : null);
  return new Map([...out].filter((x): x is [string, string] => x[1] !== null));
}

/**
 * The label set of a merged file that a new shape of `who` goes into (#453): `regions__<id>`, as allineate.merge names the sets of its people.
 * Never `regions` itself: that one holds what a reviewer accepted. The id is the one that the person has in the file (by id, or by a name
 * of peopleNames), else one made from the name, else `new`. It holds letters, digits, `_` and `-`, and the set's name at most 64 characters.
 */
export function personSet(task: string, who: string, people: readonly string[], names: ReadonlyMap<string, string> = new Map()): string {
  const max = 64 - task.length - 2;
  const letters = who.normalize('NFKD').replace(/\p{M}+/gu, ''); // without their accents
  const words = letters.replace(/[^A-Za-z0-9_]+/g, '-').replace(/^[-_]+/, '');
  const plain = words.slice(0, max).replace(/[-_]+$/, '');
  const low = plain.toLowerCase();
  const as = who.trim().toLowerCase();
  const known = names.get(as) ?? people.find((p) => [as, low].includes(p.toLowerCase()));
  if (known && known.length <= max) return `${task}__${known}`;
  return `${task}__${!low || low === MERGED || low === 'anonymous' ? NEW : plain}`;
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
  f: Factor,
): { index: number; vertices: [number, number][] } {
  if (!points.length) return { index: 0, vertices: [] };
  const [pa, pb] = inPlaneAxes(axis);
  const ga = (p: ArrayLike<number>, ax: Axis) => p[dimIdx[ax]] ?? 0;
  const index = toLevelIndex(ga(points[0]!, axis), off[AXIS_INDEX[axis]], factorAt(f, axis));
  const vertices: [number, number][] = [];
  for (const p of points) {
    const v: [number, number] = [
      toLevelCoord(ga(p, pa), off[AXIS_INDEX[pa]], factorAt(f, pa)),
      toLevelCoord(ga(p, pb), off[AXIS_INDEX[pb]], factorAt(f, pb)),
    ];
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
/** A label's term: a CURIE, PREFIX:LOCAL (e.g. UBERON:0000956). */
export const CURIE_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}:[A-Za-z0-9_.~-]{1,192}$/;
/** A label's IRI: absolute http(s), no whitespace or quotes. */
export const IRI_RE = /^https?:\/\/[^\s"'<>]{1,2040}$/;
const isClassId = (c: unknown): c is number => typeof c === 'number' && Number.isInteger(c) && c > 0 && c < 256;

/**
 * A label from outside (a shared link, a pasted description) as the label schema (1.2.0) accepts it, or null: `source` one of
 * list, ontology, text; a non-empty `text`; string `list` / `term` / `ontology` / `version` (at most 256 characters) and `iri`
 * (at most 2048); `term` a CURIE and `iri` an absolute http(s) IRI; `list` required for a list label, and `term`, `iri` and
 * `ontology` for an ontology one (issue #148); `class` a class id (`isClass`, by default any id 1..255). Unknown keys are
 * dropped.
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
  if (out.term !== undefined && !CURIE_RE.test(out.term)) return null;
  if (out.iri !== undefined && !IRI_RE.test(out.iri)) return null;
  if (out.source === 'list' && !out.list) return null;
  if (out.source === 'ontology' && !(out.term && out.iri && out.ontology)) return null;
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
  /** the outline's color, #rrggbb (regions list, #149); absent: the default */
  color?: string;
  /** a name that a person typed for this one shape; absent: the page names it after its label (Cortex 1) */
  name?: string;
  /** its number within its label, given when it was drawn (numbers.ts); absent: not numbered yet */
  number?: number;
  /** the image it is on, when that is not the first one but one beside it (#461) */
  on?: string;
  /** a shape on a picture that is cut at an angle (tilted.ts): its plane there. `axis` is then z and `index` 0, and the vertices are um along a and b */
  plane?: { point_um: Vec3; a: Vec3; b: Vec3 };
  /** what people said about it (comments.ts); a link does not carry them */
  records?: readonly Rec[];
}

/** An outline color as shapes store it: #rrggbb, lower case; null for anything else. */
export const shapeColor = (c: unknown): string | null => (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c.toLowerCase() : null);

/** A shape's own name as shapes store it: one line without control characters; null when nothing is left. */
export function shapeName(n: unknown): string | null {
  if (typeof n !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const t = n.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
  return t.slice(0, LABEL_MAX).trim() || null;
}

/** A shape's number within its label as shapes store it: a whole number from 1; null for anything else. */
export const shapeNumber = (n: unknown): number | null =>
  Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 1e6 ? (n as number) : null;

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

/** a line drawn by hand this long (points), whose ends are this near on screen (pixels), is meant as an outline */
export const SHUT = { points: 12, px: 16, longer: 4 };
/** a line that ends where it began is closed: its ends are near each other, and it went clearly further than that (`reach`: a finger may miss by more) */
export function endsAtStart(line: readonly (readonly number[])[], reach = 1): boolean {
  const far = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!);
  if (line.length <= SHUT.points) return false;
  const gap = far(line[0]!, line.at(-1)!);
  const length = line.slice(1).reduce((n, q, i) => n + far(line[i]!, q), 0);
  return gap <= SHUT.px * reach && length > SHUT.px && length > SHUT.longer * gap;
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
    ...(s.color ? { color: s.color } : {}),
    ...(s.name ? { name: s.name } : {}),
    ...(s.number ? { number: s.number } : {}),
    ...(s.plane ? { plane: s.plane } : {}),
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
    ...(shapeColor(m.color) ? { color: shapeColor(m.color)! } : {}),
    ...(shapeName(m.name) ? { name: shapeName(m.name)! } : {}),
    ...(shapeNumber(m.number) ? { number: shapeNumber(m.number)! } : {}),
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
  f: Factor,
  rest: (k: string) => number,
): number[][] {
  const [pa, pb] = inPlaneAxes(s.axis);
  const at = (ax: Axis, v: number) => fromLevelCoord(v, off[AXIS_INDEX[ax]], factorAt(f, ax));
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
  /** many small objects in place of voxels of its own (#681): `data` is empty then */
  cells?: Cells;
  /** blocks from a loaded document, or objects: the provenance record of their voxels */
  prov?: Record<string, unknown>;
  /** without a shape: the image it is of, as a shape's `on` says it */
  on?: string;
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
export function shapeEdit(id: number, task: string, shape: Shape, raster: PlaneMask | { box: Edit['box']; mask: Uint8Array } | null): Edit {
  if (!raster || !shape.closed || !shape.fill) return { id, task, box: [0, 0, 0, 0, 0, 0], data: new Uint8Array(0), fill: null, shape };
  const fill = shape.mode === 'add' ? shape.cls : 0;
  if ('box' in raster) return { id, task, box: raster.box, data: raster.mask, fill, shape }; // on a tilted plane: a box of voxels
  const { a0, b0, h, w, mask } = raster;
  if (mask.length !== h * w) throw new RangeError(`mask has ${mask.length} values, expected ${h} x ${w}`);
  const index = shape.index;
  // the plane mask is already C order for every axis: (1, h, w) for z, (h, 1, w) for y, (h, w, 1) for x
  const box: Edit['box'] =
    shape.axis === 'z' ? [index, a0, b0, 1, h, w] : shape.axis === 'y' ? [a0, index, b0, h, 1, w] : [a0, b0, index, h, w, 1];
  return { id, task, box, data: mask, fill, shape };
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
    if (e.cells) {
      paintRuns(e.cells.runs, out, x0, x1, y0, y1, z0, z1);
      continue;
    }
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

// ---------------------------------------------------------------------------------------------------- shape editing (#147)
//
// Editing a shape changes its vertices (or whether it is open or closed), never its plane: axis, index and level stay, so an
// edited shape is shown and filled exactly where it was drawn (#146, #153). The edit tool works in screen pixels (hit tests)
// and stores label-level voxel coordinates; displayToViewport is the inverse of viewportToDisplay for that.

export type V2 = [number, number];

/**
 * Display coordinates -> the panel pixel offset from the viewport centre (CSS pixels, y down): the inverse of viewportToDisplay
 * for points on the panel's plane (least squares over the two in-plane columns of the inverse view matrix, so a point off the
 * plane lands on its projection).
 */
export function displayToViewport(invView: ArrayLike<number>, display: ArrayLike<number>): V2 {
  const m = (i: number) => invView[i] ?? 0;
  const c0 = [m(0), m(1), m(2)];
  const c1 = [m(4), m(5), m(6)];
  const r = [0, 1, 2].map((i) => (display[i] ?? 0) - m(12 + i));
  const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const a = dot(c0, c0);
  const b = dot(c0, c1);
  const d = dot(c1, c1);
  const p = dot(c0, r);
  const q = dot(c1, r);
  const det = a * d - b * b;
  if (!(Math.abs(det) > 1e-30)) return [0, 0];
  return [(p * d - q * b) / det, (q * a - p * b) / det];
}

/**
 * A shape's vertices as global coordinates (one array per vertex, in the order of the global dimensions) on the plane of the
 * current position: the in-plane axes from the vertices, the shape's axis and every other dimension from `position`.
 */
export function shapeGlobal(
  s: Pick<Shape, 'axis' | 'vertices'>,
  position: ArrayLike<number>,
  dimIdx: Record<Axis, number>,
  off: Vec3,
  f: Factor,
): number[][] {
  const [pa, pb] = inPlaneAxes(s.axis);
  return s.vertices.map(([a, b]) => {
    const g = Array.from(position);
    g[dimIdx[pa]] = fromLevelCoord(a, off[AXIS_INDEX[pa]], factorAt(f, pa));
    g[dimIdx[pb]] = fromLevelCoord(b, off[AXIS_INDEX[pb]], factorAt(f, pb));
    return g;
  });
}

/**
 * Where to look at a shape (regions list, #149): the global level-0 coordinates of its plane (the centre of its label voxel
 * along its axis) and of the centre of its vertices' bounding box in the plane.
 */
export function shapeCentre(s: Pick<Shape, 'axis' | 'index' | 'vertices'>, off: Vec3, f: Factor): Record<Axis, number> {
  const [pa, pb] = inPlaneAxes(s.axis);
  const mid = (i: 0 | 1) => {
    const v = s.vertices.map((p) => p[i]);
    return v.length ? (Math.min(...v) + Math.max(...v)) / 2 : 0;
  };
  const out = { z: 0, y: 0, x: 0 } as Record<Axis, number>;
  out[s.axis] = fromLevelCoord(s.index, off[AXIS_INDEX[s.axis]], factorAt(f, s.axis));
  out[pa] = fromLevelCoord(mid(0), off[AXIS_INDEX[pa]], factorAt(f, pa));
  out[pb] = fromLevelCoord(mid(1), off[AXIS_INDEX[pb]], factorAt(f, pb));
  return out;
}

/** A global position -> its in-plane label-level voxel coordinates [a, b] on a plane normal to `axis`. */
export function globalToPlane(g: ArrayLike<number>, axis: Axis, dimIdx: Record<Axis, number>, off: Vec3, f: Factor): V2 {
  const [pa, pb] = inPlaneAxes(axis);
  return [
    toLevelCoord(g[dimIdx[pa]] ?? 0, off[AXIS_INDEX[pa]], factorAt(f, pa)),
    toLevelCoord(g[dimIdx[pb]] ?? 0, off[AXIS_INDEX[pb]], factorAt(f, pb)),
  ];
}

/** what an image beside the first one can be (#461): a part of layer names and of the names of label documents, so a link cannot bring others */
export const isBesideRole = (role: string): boolean => /^(?:photo|mri|image-[A-Za-z0-9_-]{1,40})$/.test(role);
/** the role of the view of a picture (`image:BF`: another image of the piece) as layers and label documents have it (`image-BF`) */
export const besideRole = (view: string): string =>
  view.startsWith('image:')
    ? `image-${view
        .slice(6)
        .replace(/[^A-Za-z0-9_-]/g, '_')
        .slice(0, 40)}`
    : view;

/**
 * The volume of an image that stands beside the first one (#461), as an outline of a link states it: only what the label document needs, and
 * null when it is not one. `asset`: the image that the outline says it is on.
 */
export function besideVolume(v: unknown, asset: string): Record<string, unknown> | null {
  if (!v || typeof v !== 'object') return null;
  const { shape, voxel_size_um: size, origin_um: origin, pixel_axes: px, dandiset, content, ...o } = v as Record<string, unknown>;
  const three = (x: unknown, ok: (n: number) => boolean): x is number[] =>
    Array.isArray(x) && x.length === 3 && x.every((n) => typeof n === 'number' && Number.isFinite(n) && ok(n));
  const level = o.level as number; // another image of a section can be drawn on at a coarser one
  if (o.asset !== asset || !/^[\w.+-]{1,400}$/.test(asset) || !Number.isInteger(level) || level < 0 || level > 31) return null;
  if (!three(shape, (n) => Number.isInteger(n) && n > 0 && n <= 1e6) || !three(size, (n) => n > 0) || !three(origin, () => true))
    return null;
  return {
    shape,
    voxel_size_um: size,
    origin_um: origin,
    level,
    ...(typeof dandiset === 'string' && /^\d{6}$/.test(dandiset) ? { dandiset } : {}),
    asset,
    ...(typeof content === 'string' && content.length <= 200 ? { content } : {}),
    ...(Array.isArray(px) && px.length <= 3 && px.every((a) => a === 'z' || a === 'y' || a === 'x') ? { pixel_axes: px } : {}),
  };
}

/** The vertex nearest to p (any 2-D units) and its distance; i = -1 when there are no vertices. */
export function nearestVertex(pts: readonly (readonly [number, number])[], p: readonly [number, number]): { i: number; d: number } {
  let i = -1;
  let d = Infinity;
  pts.forEach(([x, y], k) => {
    const dk = Math.hypot(x - p[0], y - p[1]);
    if (dk < d) {
      d = dk;
      i = k;
    }
  });
  return { i, d };
}

/**
 * The edge nearest to p: edge i runs from vertex i to vertex i + 1 (for a closed shape the last edge returns to vertex 0); `t`
 * the position along it (0..1), `at` the nearest point on it, `d` the distance. i = -1 when there is no edge.
 */
export function nearestEdge(
  pts: readonly (readonly [number, number])[],
  closed: boolean,
  p: readonly [number, number],
): { i: number; t: number; d: number; at: V2 } {
  let best = { i: -1, t: 0, d: Infinity, at: [0, 0] as V2 };
  const n = pts.length;
  const edges = closed && n > 2 ? n : n - 1;
  for (let i = 0; i < edges; i++) {
    const [x0, y0] = pts[i]!;
    const [x1, y1] = pts[(i + 1) % n]!;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const L2 = dx * dx + dy * dy;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((p[0] - x0) * dx + (p[1] - y0) * dy) / L2)) : 0;
    const at: V2 = [x0 + t * dx, y0 + t * dy];
    const d = Math.hypot(p[0] - at[0], p[1] - at[1]);
    if (d < best.d) best = { i, t, d, at };
  }
  return best;
}

/** Whether p is inside the closed polygon `pts` (even-odd rule). */
export function pointInPolygon(pts: readonly (readonly [number, number])[], p: readonly [number, number]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i]!;
    const [xj, yj] = pts[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Whether a closed polygon (even-odd rule, as pointInPolygon) holds a point of whole numbers: the centre of a voxel of its plane, were
 * the plane to go on beyond the image. An outline that holds no voxel centre of the image, but one here, lies beside the image and is
 * not too small (#365). By rows, from the top: a large outline finds one in its first rows.
 */
export function holdsVoxelCentre(pts: readonly (readonly [number, number])[]): boolean {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of pts) {
    lo = Math.min(lo, p[1]);
    hi = Math.max(hi, p[1]);
  }
  for (let y = Math.ceil(lo); y <= hi; y++) {
    const xs: number[] = [];
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i]!;
      const [xj, yj] = pts[j]!;
      if (yi > y !== yj > y) xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
    }
    xs.sort((a, b) => a - b);
    // inside where an odd number of crossings lie to the right: from xs[2k] up to, not including, xs[2k + 1]
    for (let k = 0; k + 1 < xs.length; k += 2) if (Math.ceil(xs[k]!) < xs[k + 1]!) return true;
  }
  return false;
}

/** Absolute area of a closed polygon (shoelace). */
export function polygonArea(pts: readonly (readonly [number, number])[]): number {
  let s = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) s += (pts[j]![0] + pts[i]![0]) * (pts[j]![1] - pts[i]![1]);
  return Math.abs(s) / 2;
}

/**
 * Ramer-Douglas-Peucker on a closed outline: split at the first vertex and the vertex farthest from it, simplify both halves as
 * open paths (simplifyOpen) and join them. The first vertex is kept; the result has at least 3 vertices when the input had.
 * `tol` is in the units of the points: for shapes, the shape's own label-voxel grid on its plane, not micrometres, so on an
 * anisotropic plane (x-z, y-z) the same tolerance spans different physical distances along the two axes.
 */
export function simplifyClosed(points: readonly (readonly [number, number])[], tol: number): V2[] {
  const p = points.map(([a, b]) => [a, b] as V2);
  if (!(tol > 0) || p.length < 4) return p;
  const far = farthestFromFirst(p);
  const first = simplifyOpen(p.slice(0, far + 1), tol);
  const second = simplifyOpen([...p.slice(far), p[0]!], tol);
  const out = [...first, ...second.slice(1, -1)];
  if (out.length >= 3) return out;
  // a nearly flat outline: keep the first vertex, the farthest one and the vertex farthest from the chord between them
  const [a, b] = [p[0]!, p[far]!];
  let k = -1;
  let kd = -1;
  p.forEach((v, i) => {
    if (i === 0 || i === far) return;
    const d = Math.abs((b[0] - a[0]) * (v[1] - a[1]) - (b[1] - a[1]) * (v[0] - a[0]));
    if (d > kd) {
      kd = d;
      k = i;
    }
  });
  return [0, far, k].sort((x, y) => x - y).map((i) => p[i]!);
}
const farthestFromFirst = (p: readonly V2[]): number => {
  let far = 1;
  let fd = -1;
  p.forEach(([a, b], i) => {
    const d = Math.hypot(a - p[0]![0], b - p[0]![1]);
    if (d > fd) {
      fd = d;
      far = i;
    }
  });
  return far;
};

/**
 * One edit of a shape's geometry -> its new vertices and open / closed state, or the reason it is refused. The plane never
 * changes. `fill` is what a shape becomes when it is closed (open lines never fill).
 *   move:     vertex i to v            insert: a new vertex v before index i (so it becomes vertex i)
 *   delete:   vertex i                 translate: every vertex by d = [da, db]
 *   simplify: Douglas-Peucker, tolerance tol voxels       close / open: convert between a closed shape and an open line
 *   fill:     a closed shape gets its area, or is an outline only
 */
export type ShapeOp =
  | { op: 'move'; i: number; v: V2 }
  | { op: 'insert'; i: number; v: V2 }
  | { op: 'delete'; i: number }
  | { op: 'translate'; d: V2 }
  | { op: 'simplify'; tol: number }
  | { op: 'close'; fill: boolean }
  | { op: 'open' }
  | { op: 'fill'; fill: boolean };

export function applyShapeOp(
  s: Pick<Shape, 'kind' | 'closed' | 'fill' | 'vertices'>,
  o: ShapeOp,
): { kind: ShapeKind; closed: boolean; fill: boolean; vertices: V2[] } | { error: string } {
  const vs = s.vertices.map(([a, b]) => [a, b] as V2);
  const n = vs.length;
  const finite = (v: readonly number[]) => v.length === 2 && v.every((x) => Number.isFinite(x));
  const same = { kind: s.kind, closed: s.closed, fill: s.fill };
  const idx = (i: number, max: number) => Number.isInteger(i) && i >= 0 && i < max;
  switch (o.op) {
    case 'move':
      if (!idx(o.i, n) || !finite(o.v)) return { error: 'no such point' };
      vs[o.i] = [o.v[0], o.v[1]];
      return { ...same, vertices: vs };
    case 'insert':
      if (!idx(o.i, n + 1) || !finite(o.v)) return { error: 'no such edge' };
      vs.splice(o.i, 0, [o.v[0], o.v[1]]);
      return { ...same, vertices: vs };
    case 'delete':
      if (!idx(o.i, n)) return { error: 'no such point' };
      if (n - 1 < minVertices(s.kind))
        return { error: `a ${s.kind} needs at least ${minVertices(s.kind)} points: delete the shape instead` };
      vs.splice(o.i, 1);
      return { ...same, vertices: vs };
    case 'translate':
      if (!finite(o.d)) return { error: 'not a displacement' };
      return { ...same, vertices: vs.map(([a, b]) => [a + o.d[0], b + o.d[1]] as V2) };
    case 'simplify': {
      if (!(o.tol > 0)) return { error: 'the tolerance must be positive' };
      const out = s.closed ? simplifyClosed(vs, o.tol) : simplifyOpen(vs, o.tol);
      return { ...same, vertices: out };
    }
    case 'close':
      if (s.closed) return { error: 'the shape is already closed' };
      if (n < 3) return { error: 'a closed shape needs at least 3 vertices' };
      return { kind: 'polygon', closed: true, fill: o.fill, vertices: vs };
    case 'open':
      if (!s.closed) return { error: 'the shape is already open' };
      return { kind: 'line', closed: false, fill: false, vertices: vs };
    case 'fill':
      if (!s.closed) return { error: 'an open line has no area: close it first' };
      return { ...same, fill: o.fill, vertices: vs };
  }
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
  /** Edits that are there from the start of the history, as those of a loaded file: undo never takes them off. Redo stays. */
  addBase(...edits: Edit[]): void {
    if (!edits.length) return;
    this.history = this.history.map((h) => [...h, ...edits]);
    this.rev++;
  }
  /** Take edits of addBase out again, from every step: a file that could not be shown (#453). */
  takeBase(...edits: Edit[]): void {
    const out = new Set(edits);
    this.history = this.history.map((h) => h.filter((e) => !out.has(e)));
    this.rev++;
  }
  /** Replace edit `id` with `next`, in place (so the drawing order stays): one undo step. False if there is no such edit. */
  replace(id: number, next: Edit): boolean {
    const i = this.edits.findIndex((e) => e.id === id);
    if (i < 0) return false;
    const list = this.edits.slice();
    list[i] = next;
    this.commit(list);
    return true;
  }
  /** Change several edits in place, as one undo step. `f` returns an edit that stays as it is unchanged. False if none changed. */
  replaceEach(f: (e: Edit) => Edit): boolean {
    const list = this.edits.map(f);
    if (list.every((e, i) => e === this.edits[i])) return false;
    this.commit(list);
    return true;
  }
  /** Remove edit `id`: one undo step. False if there is no such edit. */
  remove(id: number): boolean {
    if (!this.edits.some((e) => e.id === id)) return false;
    this.commit(this.edits.filter((e) => e.id !== id));
    return true;
  }
  /** Whether an edit of this kind is there, or was up to this step or is after it: undo and redo then need what it is drawn on. */
  holds(f: (e: Edit) => boolean): boolean {
    return this.history.some((h) => h.some(f));
  }
  /** The edit holding the shape with id `sid`, if any. */
  shapeEdit(sid: string): Edit | undefined {
    return this.edits.find((e) => e.shape?.id === sid);
  }
  /** The shape with id `sid` as it was last, also when it was removed since (up to this step). */
  lastShape(sid: string): Shape | undefined {
    for (let i = this.at; i >= 0; i--) {
      const e = this.history[i]!.find((x) => x.shape?.id === sid);
      if (e) return e.shape;
    }
    return undefined;
  }
  /** Change edits in every step of the history (a name given later, say): undo does not take it back. `f` returns an unchanged edit as it is. */
  rewrite(f: (e: Edit) => Edit): void {
    const seen = new Map<Edit, Edit>();
    const now = (e: Edit) => {
      if (!seen.has(e)) seen.set(e, f(e));
      return seen.get(e)!;
    };
    this.history = this.history.map((h) => h.map(now));
    this.rev++;
  }
  clear(task?: string): void {
    const keep = task === undefined ? [] : this.edits.filter((e) => e.task !== task);
    if (keep.length !== this.edits.length) this.commit(keep);
  }
  /** how many steps undo can take back */
  get depth(): number {
    return this.at;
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

/** a ring of 2-D points [[a, b], ...] as rescaleLabels moves it */
const isRing = (r: unknown): r is [number, number][] =>
  Array.isArray(r) && r.every((p) => Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === 'number'));

/** A plane given by a point and two directions, not one across z, y or x (label schema 1.6.0, #461) */
export const isTilted = (p: unknown): p is { point_um: Vec3; a: Vec3; b: Vec3 } => {
  const q = p as Record<string, unknown> | null;
  return !!q && typeof q === 'object' && !('axis' in q) && ['point_um', 'a', 'b'].every((n) => Array.isArray(q[n]) && q[n].length === 3);
};
/** how many shapes of a label document lie on a tilted plane: the page keeps them, and cannot show them yet */
export const countTilted = (doc: { annotations?: unknown }): number =>
  (Array.isArray(doc.annotations) ? doc.annotations : []).filter((a) => isTilted(a?.geometry?.plane)).length;

/** the outline on a tilted plane when each axis (z, y, x) is `k` times as long: the directions stay of length 1 and at right angles */
function rescaleTilted(g: Record<string, unknown>, k: Vec3): void {
  const p = g.plane as { point_um: Vec3; a: Vec3; b: Vec3 };
  const by = (v: Vec3) => v.map((x, i) => x * k[i]!) as Vec3;
  const dot = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const a = by(p.a);
  const b = by(p.b);
  const la = Math.hypot(...a);
  const ua = a.map((x) => x / la) as Vec3;
  const lean = dot(b, ua);
  const rest = b.map((x, i) => x - lean * ua[i]!) as Vec3;
  const lb = Math.hypot(...rest);
  g.plane = { ...p, point_um: by(p.point_um), a: ua, b: rest.map((x) => x / lb) };
  const ring = (r: [number, number][]) => r.map(([s, t]) => [s * la + t * lean, t * lb]);
  if (isRing(g.vertices_um)) g.vertices_um = ring(g.vertices_um);
  if (Array.isArray(g.rings_um) && g.rings_um.every(isRing)) g.rings_um = g.rings_um.map(ring);
}

/**
 * A label document (its text) for the same image with another voxel size: shapes are at places in the image, so every coordinate in um
 * is worked out again from the pixel it names. `from` and `to`: um per voxel of the label grid (z, y, x). `pixelAxes`: axes whose size is
 * still not known. Radii follow the x axis. Voxels, ids, provenance and everything else stay as they are, but a version record goes: its
 * checksum was that of the other coordinates. Only well-formed outlines are moved: anything else is left as it is, for allineate.labels
 * to refuse with a reason, and nothing here throws on it.
 */
export function rescaleLabels(text: string, from: Vec3, to: Vec3, pixelAxes: readonly string[] = []): string {
  const doc = JSON.parse(text) as Record<string, unknown>;
  const lab = (doc.schema === 'allineate.project' ? doc.labels : doc) as Record<string, unknown>;
  const k = [0, 1, 2].map((a) => to[a]! / from[a]!) as Vec3;
  const zyx = (p: unknown) => (Array.isArray(p) && p.length === 3 ? p.map((v: number, a) => v * k[a]!) : p);
  const vol = lab.volume as Record<string, unknown>;
  vol.voxel_size_um = zyx(vol.voxel_size_um);
  vol.origin_um = zyx(vol.origin_um);
  if (pixelAxes.length) vol.pixel_axes = [...pixelAxes];
  else delete vol.pixel_axes;
  for (const an of (Array.isArray(lab.annotations) ? lab.annotations : []) as Record<string, unknown>[]) {
    const g = an.geometry as Record<string, unknown> | undefined;
    if (!g || typeof g !== 'object') continue;
    const plane = g.plane as { axis?: Axis; position_um?: number } | undefined;
    if (plane && (plane.axis === 'z' || plane.axis === 'y' || plane.axis === 'x') && typeof plane.position_um === 'number') {
      const [pa, pb] = inPlaneAxes(plane.axis);
      plane.position_um *= k[AXIS_INDEX[plane.axis]]!;
      const ring = (r: [number, number][]) => r.map(([a, b]) => [a * k[AXIS_INDEX[pa]]!, b * k[AXIS_INDEX[pb]]!]);
      if (isRing(g.vertices_um)) g.vertices_um = ring(g.vertices_um);
      if (Array.isArray(g.rings_um) && g.rings_um.every(isRing)) g.rings_um = g.rings_um.map(ring);
    }
    if (isTilted(plane)) rescaleTilted(g, k);
    if (Array.isArray(g.points_um)) g.points_um = g.points_um.map(zyx);
    for (const q of ['position_um', 'min_um', 'max_um', 'radii_um']) if (q in g) g[q] = zyx(g[q]);
    if (typeof g.radius_um === 'number') g.radius_um *= k[2];
  }
  delete lab.version;
  delete lab.history;
  return JSON.stringify(doc);
}

// shapes on a picture that is cut at an angle to its own axes (#461)
export * from './tilted.js';
// many small objects as one annotation (#681)
export * from './cells.js';
