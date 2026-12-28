// Where the names of the dashed outlines go (issue #461): each inside its shape or at its edge, none over another one. A name without
// room is left out: the label at the pointer has it. Pure, in pixels of one view.
import type { V2 } from './trace.js';

/** left, top, right, bottom */
export type Box = readonly [number, number, number, number];
export interface Tagged {
  /** the outline, then its holes */
  rings: readonly (readonly V2[])[];
  closed: boolean;
  /** the size of its name; null: a shape of this image, which has none, but no name of a larger one goes on it */
  size: V2 | null;
}
const GAP = 4;
/** a shape smaller than this gets no name on the image */
const SMALL = 30;
const ROWS = 9;

const boxOf = (points: readonly V2[]): Box =>
  points.reduce<Box>(
    (b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)],
    [Infinity, Infinity, -Infinity, -Infinity],
  );
const span = (b: Box) => Math.max(b[2] - b[0], b[3] - b[1]);
const meet = (a: Box, b: Box) => a[0] < b[2] + GAP && b[0] < a[2] + GAP && a[1] < b[3] + GAP && b[1] < a[3] + GAP;

/** the parts of the row `y` that lie inside, as [from, to, from, to, ...] */
function across(rings: Tagged['rings'], y: number): number[] {
  const xs: number[] = [];
  for (const r of rings)
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [[xi, yi], [xj, yj]] = [r[i]!, r[j]!];
      if (yi > y !== yj > y) xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
    }
  return xs.sort((a, b) => a - b);
}
/** the parts that both have */
function both(a: readonly number[], b: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < a.length; i += 2)
    for (let k = 0; k + 1 < b.length; k += 2) {
      const [from, to] = [Math.max(a[i]!, b[k]!), Math.min(a[i + 1]!, b[k + 1]!)];
      if (to > from) out.push(from, to);
    }
  return out;
}
/** the middle one first, then to both sides */
const fromMiddle = (n: number) =>
  Array.from({ length: n }, (_, i) => i).sort((a, b) => Math.abs(a - (n - 1) / 2) - Math.abs(b - (n - 1) / 2));

/** The left upper corner of the name of each shape; null: it has no room. `view`: the part of the picture that is seen. */
export function placeTags(shapes: readonly Tagged[], view: Box): (V2 | null)[] {
  const boxes = shapes.map((s) => boxOf(s.rings[0] ?? []));
  const out: (V2 | null)[] = shapes.map(() => null);
  const taken: Box[] = [];
  const at = (i: number, x: number, y: number, edge = false): boolean => {
    const [w, h] = shapes[i]!.size!;
    const b: Box = [x, y, x + w, y + h];
    if (b[0] < view[0] || b[1] < view[1] || b[2] > view[2] || b[3] > view[3] || taken.some((t) => meet(b, t))) return false;
    // a name does not lie on another shape that it would seem to name: beside its own one on none, inside it on no smaller one
    if (boxes.some((q, k) => k !== i && (edge || span(q) < span(boxes[i]!)) && meet(b, q))) return false;
    taken.push(b);
    out[i] = [x, y];
    return true;
  };
  function inside(i: number): boolean {
    const { rings, size } = shapes[i]!;
    const [w, h] = [size![0] + 2 * GAP, size![1] + 2 * GAP];
    const [top, bottom] = [Math.max(boxes[i]![1], view[1]), Math.min(boxes[i]![3], view[3])];
    if (bottom - top < h || boxes[i]![2] - boxes[i]![0] < w) return false;
    for (const k of fromMiddle(ROWS)) {
      const y = top + ((bottom - top - h) * k) / (ROWS - 1);
      const free = [0.25, 0.5, 0.75, 1].reduce((t, f) => both(t, across(rings, y + f * h)), both(across(rings, y), [view[0], view[2]]));
      for (let j = 0; j + 1 < free.length; j += 2) {
        const [from, to] = [free[j]!, free[j + 1]!];
        if (to - from < w) continue;
        if ([(from + to - w) / 2, from, to - w].some((x) => at(i, x + GAP, y + GAP))) return true;
      }
    }
    return false;
  }
  function beside(i: number): boolean {
    const { rings, closed } = shapes[i]!;
    const size = shapes[i]!.size!;
    const line = rings[0]!;
    const by = ([x, y]: V2) => at(i, x - size[0] / 2, y - size[1] - 2 * GAP, true) || at(i, x - size[0] / 2, y + 2 * GAP, true);
    if (!closed) return fromMiddle(5).some((k) => by(along(line, (k + 1) / 6)));
    const [first, last] = [line.reduce((a, p) => (p[1] < a[1] ? p : a)), line.reduce((a, p) => (p[1] > a[1] ? p : a))];
    return at(i, first[0] - size[0] / 2, first[1] - size[1] - 2 * GAP, true) || at(i, last[0] - size[0] / 2, last[1] + 2 * GAP, true);
  }
  // the small ones first: a large one has more places for its name
  const order = shapes
    .map((_, i) => i)
    .filter((i) => shapes[i]!.size && span(boxes[i]!) >= SMALL && meet(boxes[i]!, view))
    .sort((a, b) => span(boxes[a]!) - span(boxes[b]!));
  const left = order.filter((i) => !shapes[i]!.closed || !inside(i));
  for (const i of left) beside(i);
  return out;
}
/** the point of a line at this part of its length */
function along(line: readonly V2[], part: number): V2 {
  const steps = line.slice(1).map((p, i) => Math.hypot(p[0] - line[i]![0], p[1] - line[i]![1]));
  let rest = part * steps.reduce((t, d) => t + d, 0);
  for (const [i, d] of steps.entries()) {
    if (rest <= d && d > 0) return [0, 1].map((k) => line[i]![k]! + ((line[i + 1]![k]! - line[i]![k]!) * rest) / d) as unknown as V2;
    rest -= d;
  }
  return line[line.length - 1]!;
}
