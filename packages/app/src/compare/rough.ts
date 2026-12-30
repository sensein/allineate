// A first guess of how two images lie on each other, from the outline of the tissue alone (issue #280): same center, and the turn (and
// mirror) at which the outlines cover each other best. It makes the images look alike before a person matches points. Pure.

/** The tissue of an image, small: 1 where there is some. `um` is the size of one of its pixels. */
export interface Outline {
  w: number;
  h: number;
  um: number;
  on: Uint8Array;
}
export interface RoughFit {
  /** degrees, clockwise on screen, after the mirror */
  turn: number;
  mirror: boolean;
  /** where the middle of the image lies */
  x: number;
  y: number;
  /** how much of both outlines is shared, 0 to 1 */
  overlap: number;
}
/** below this the outlines are not of the same tissue, or cut off */
export const ROUGH_MIN = 0.75;
/** a mirrored image has to fit clearly better: brains are nearly the same on both sides */
const MIRROR_GAIN = 0.03;
const SIZE = 256;

const quantile = (sorted: ArrayLike<number>, q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
/**
 * What differs from the empty glass: the glass has the value of most pixels along the edge, and what differs from it more than these pixels
 * do among themselves is tissue. `data`: channels one after the other, each `w` x `h`. Null when nothing stands out.
 */
export function outlineOf(data: ArrayLike<number>, w: number, h: number, channels: number, um: number): Outline | null {
  const step = Math.max(1, Math.ceil(Math.max(w, h) / SIZE));
  const [W, H] = [Math.floor(w / step), Math.floor(h / step)];
  if (W < 8 || H < 8) return null;
  const d = new Float64Array(W * H);
  let noise = 0;
  for (let c = 0; c < channels; c++) {
    const at = (x: number, y: number) => data[(c * h + y * step) * w + x * step] ?? 0;
    const edge: number[] = [];
    for (let x = 0; x < W; x++) edge.push(at(x, 0), at(x, H - 1));
    for (let y = 0; y < H; y++) edge.push(at(0, y), at(W - 1, y));
    const glass = quantile(
      edge.sort((a, b) => a - b),
      0.5,
    );
    const off = edge.map((v) => Math.abs(v - glass)).sort((a, b) => a - b);
    noise = Math.max(noise, quantile(off, 0.7));
    for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) d[i] = Math.max(d[i]!, Math.abs(at(x, y) - glass));
  }
  const cut = Math.max(3 * noise, 0.1 * quantile(Float64Array.from(d).sort(), 0.98));
  if (!(cut > 0)) return null;
  const on = Uint8Array.from(d, (v) => +(v > cut));
  return on.some(Boolean) ? { w: W, h: H, um: um * step, on } : null;
}

const middle = (o: Outline) => {
  let [n, x, y] = [0, 0, 0];
  for (let j = 0, i = 0; j < o.h; j++)
    for (let k = 0; k < o.w; k++, i++)
      if (o.on[i]) {
        n++;
        x += k + 0.5;
        y += j + 0.5;
      }
  return { n, x: x / n, y: y / n };
};
/**
 * How image `a` lies on image `b`, in um from the middle of `b`: the turn, mirror, and place of its pose (align.ts) when `b` lies unturned. Null when the
 * outlines do not fit.
 */
export function roughFit(a: Outline, b: Outline): RoughFit | null {
  const [p, q] = [middle(a), middle(b)];
  const pts: [number, number][] = [];
  const every = Math.max(1, Math.floor(p.n / 4000));
  for (let i = 0, n = 0; i < a.on.length; i++)
    if (a.on[i] && n++ % every === 0) pts.push([((i % a.w) + 0.5 - p.x) * a.um, (Math.floor(i / a.w) + 0.5 - p.y) * a.um]);
  const [areaA, areaB] = [p.n * a.um ** 2, q.n * b.um ** 2];
  const overlap = (turn: number, mirror: boolean, dx: number, dy: number) => {
    const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
    let hit = 0;
    for (const [x0, y] of pts) {
      const x = mirror ? -x0 : x0;
      const k = Math.floor((cos * x - sin * y + dx) / b.um + q.x);
      const j = Math.floor((sin * x + cos * y + dy) / b.um + q.y);
      if (k >= 0 && j >= 0 && k < b.w && j < b.h) hit += b.on[j * b.w + k]!;
    }
    const both = (hit / pts.length) * areaA;
    return both / (areaA + areaB - both);
  };
  const search = (mirror: boolean) => {
    let best = { turn: 0, dx: 0, dy: 0, o: overlap(0, mirror, 0, 0) };
    // the smallest turn first: of two that fit as well (a round or symmetric outline) it is kept
    for (let t = 5; t <= 180; t += 5)
      for (const turn of [t, -t]) {
        const o = overlap(turn, mirror, 0, 0);
        if (o > best.o + 0.005) best = { turn, dx: 0, dy: 0, o };
      }
    for (let s = 4; s >= 0.25; s /= 2)
      for (let again = true, n = 0; again && n < 20; n++) {
        again = false;
        for (const [t, x, y] of [
          [1, 0, 0],
          [-1, 0, 0],
          [0, 1, 0],
          [0, -1, 0],
          [0, 0, 1],
          [0, 0, -1],
        ] as const) {
          const next = { turn: best.turn + t * s * 0.5, dx: best.dx + x * s * b.um, dy: best.dy + y * s * b.um };
          const o = overlap(next.turn, mirror, next.dx, next.dy);
          if (o > best.o + 1e-6) [best, again] = [{ ...next, o }, true];
        }
      }
    return best;
  };
  const [as, other] = [search(false), search(true)];
  const mirror = other.o > as.o + MIRROR_GAIN;
  const f = mirror ? other : as;
  if (f.o < ROUGH_MIN) return null;
  // where the middle of image a comes to lie: its outline's middle goes on that of b
  const [cos, sin] = [Math.cos((f.turn * Math.PI) / 180), Math.sin((f.turn * Math.PI) / 180)];
  const [mx, my] = [(a.w / 2 - p.x) * a.um * (mirror ? -1 : 1), (a.h / 2 - p.y) * a.um];
  return {
    turn: f.turn,
    mirror,
    x: cos * mx - sin * my + f.dx + (q.x - b.w / 2) * b.um,
    y: sin * mx + cos * my + f.dy + (q.y - b.h / 2) * b.um,
    overlap: f.o,
  };
}
