// What a model found, as outlines that the person can keep or remove (Run in Annotate, issue #450). Pure: from a label image of one
// plane to closed outlines. The label image is all that is taken from a run: numbers. Names and texts of a run never become labels.
import { simplifyClosed, type V2 } from './trace.js';

/** A closed outline of one connected piece of one value, in voxels of the label image: voxel i covers [i, i + 1). */
export interface Piece {
  value: number;
  /** voxels of the piece */
  area: number;
  /** holes in it, which an outline cannot have: they are filled, and cover this many voxels */
  holes: number;
  holeArea: number;
  /** it reaches the edge of what was run, so it may go on there */
  cut: boolean;
  /** [row, column] */
  points: V2[];
}
export interface Pieces {
  /** the largest first */
  pieces: Piece[];
  /** pieces smaller than `minArea`, left out */
  small: number;
}
/** pieces of fewer voxels than this are left out */
export const MIN_PIECE = 16;
/** how far an outline may leave the edge of the voxels, in voxels */
export const PIECE_TOLERANCE = 0.75;
/** more than this is not taken without asking */
export const MAX_PROPOSALS = 200;
export const MAX_PROPOSAL_POINTS = 20000;
/** points of one outline (a shape of a file or link has at most this many) */
const MAX_POINTS = 10000;
/** a label image larger than this is not outlined */
export const MAX_LABEL_IMAGE = 40e6;

// headings: east, south, west, north; the piece is on the right
const DX = [1, 0, -1, 0] as const;
const DY = [0, 1, 0, -1] as const;
// the voxel ahead on the right of a corner, per heading (the one ahead on the left is that of the heading before)
const RX = [0, -1, -1, 0] as const;
const RY = [0, 0, -1, -1] as const;

/**
 * The outlines of a label image (`w` x `h`, row by row; 0: nothing). Each connected piece (sides, not corners) of each value is one outline
 * through the middles of the voxel sides, so that it holds the centers of its voxels and of no others; then with fewer points, `tolerance`
 * voxels away at most.
 */
export function outlinesOf(
  lab: ArrayLike<number>,
  w: number,
  h: number,
  { minArea = MIN_PIECE, tolerance = PIECE_TOLERANCE }: { minArea?: number; tolerance?: number } = {},
): Pieces {
  if (!(w > 0 && h > 0) || lab.length !== w * h)
    throw new RangeError(`a label image of ${w} x ${h} has ${w * h} values, not ${lab.length}`);
  if (w * h > MAX_LABEL_IMAGE) throw new RangeError(`the result is too large to outline (${w} x ${h} voxels)`);
  const comp = new Int32Array(w * h);
  const seen = new Uint8Array(w * h); // upper sides that an outline has passed
  const stack: number[] = [];
  const pieces: Piece[] = [];
  let small = 0;
  let id = 0;
  for (let start = 0; start < comp.length; start++) {
    const value = lab[start]!;
    if (!value || comp[start]) continue;
    id++;
    let area = 0;
    let cut = false;
    let [x0, x1, y1] = [w, 0, 0];
    comp[start] = id;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w;
      const y = (i - x) / w;
      area++;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) cut = true;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
      const next = (j: number) => {
        if (!comp[j] && lab[j] === value) {
          comp[j] = id;
          stack.push(j);
        }
      };
      if (x > 0) next(i - 1);
      if (x < w - 1) next(i + 1);
      if (y > 0) next(i - w);
      if (y < h - 1) next(i + w);
    }
    if (area < minArea) {
      small++;
      continue;
    }
    // the first voxel is the topmost one, so its upper side is on the outer edge; the other edges are those of holes
    let outer: V2[] | null = null;
    let holes = 0;
    let holeArea = 0;
    const y0 = Math.floor(start / w);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const i = y * w + x;
        if (comp[i] !== id || seen[i] || (y > 0 && comp[i - w] === id)) continue;
        const loop = follow(comp, seen, w, h, id, x, y);
        if (outer) {
          holes++;
          holeArea += Math.abs(loop.area);
        } else outer = loop.points;
      }
    let points = simplifyClosed(outer!, tolerance);
    for (let t = tolerance * 2; points.length > MAX_POINTS; t *= 2) points = simplifyClosed(outer!, t);
    pieces.push({ value, area, holes, holeArea, cut, points });
  }
  pieces.sort((a, b) => b.area - a.area);
  return { pieces, small };
}

function follow(
  comp: Int32Array,
  seen: Uint8Array,
  w: number,
  h: number,
  id: number,
  x0: number,
  y0: number,
): { points: V2[]; area: number } {
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && comp[y * w + x] === id;
  const points: V2[] = [];
  let [x, y, d, area] = [x0, y0, 0, 0];
  do {
    if (d === 0) seen[y * w + x] = 1;
    points.push([y + DY[d]! / 2, x + DX[d]! / 2]);
    area += (x * DY[d]! - y * DX[d]!) / 2;
    x += DX[d]!;
    y += DY[d]!;
    const left = (d + 3) % 4;
    if (!on(x + RX[d]!, y + RY[d]!)) d = (d + 1) % 4;
    else if (on(x + RX[left]!, y + RY[left]!)) d = left;
  } while (x !== x0 || y !== y0 || d !== 0);
  return { points, area };
}

/** The largest pieces that are taken without asking: at most `count` of them, with at most `points` points. */
export function largest<T extends { points: readonly unknown[] }>(
  pieces: readonly T[],
  count = MAX_PROPOSALS,
  points = MAX_PROPOSAL_POINTS,
): T[] {
  const out: T[] = [];
  let n = 0;
  for (const p of pieces) {
    if (out.length >= count || n + p.points.length > points) break;
    out.push(p);
    n += p.points.length;
  }
  return out;
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
/** what a shape's `params.run` says made it, or null: a person drew it */
export function runOf(params: unknown): Record<string, unknown> | null {
  const run = params && typeof params === 'object' ? (params as { run?: unknown }).run : null;
  return run && typeof run === 'object' && !Array.isArray(run) ? (run as Record<string, unknown>) : null;
}
/**
 * The provenance record of a shape that a model found and a person kept (docs/labels/SCHEMA.md): `pseudo`, as every output of a model, so it
 * never counts as a person's label, also after the person changed it. It is worked out from the shape itself, so a link or a draft keeps it.
 * `what`: what it is the record of; one record is for all objects of a group (#681).
 */
export function runProvenance(params: unknown, what = 'this shape'): Record<string, unknown> | null {
  const run = runOf(params);
  if (!run) return null;
  const hash = run.model === 'python' ? run.code_sha256 : run.weights_sha256;
  const sha = isText(hash) ? `@${hash.slice(0, 12)}` : '';
  const date =
    isText(run.at) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(run.at) && Number.isFinite(Date.parse(run.at)) ? run.at : null;
  return {
    source: 'pseudo',
    tool: 'allineate.run',
    tool_version: `${isText(run.model) ? run.model.slice(0, 100) : 'unknown model'}${sha}`,
    ...(date ? { date } : {}),
    params: run,
    notes: `${run.model === 'python' ? 'Python code' : 'A model'} found ${what}, and a person kept ${what === 'this shape' ? 'it' : 'them'}.`,
  };
}
