// Aligning two pictures of one plane by software (issue #654): what goes in, what comes out, and the smaller copies that the fit works on.
// The method is that of FireANTs (R. Jena, P. Chaudhari, J. C. Gee, "Adaptive Riemannian optimization for multi-scale
// diffeomorphic matching", Nat Commun 2026;17:4774, doi 10.1038/s41467-026-72508-3; https://github.com/rohitrango/FireANTs, Apache License
// 2.0; notice and license: LICENSE-fireants in the folder packages/app/site/vendor). The code is our own, written for 2-D pictures; no file of FireANTs
// or of a program made from it is part of it. From the method: several sizes, local correlation, and Adam on the numbers of the
// transform. Ours: only valid pixels count, averages at the border, stopping, and everything that decides whether a fit is used.

/** Two pictures that show the same, and which pixels of them are data. Rows after each other; 0 to 1 is a good range. */
export interface Layer {
  fixed: Float32Array;
  moving: Float32Array;
  /** 1 where there is data, 0 in a gap. Left out: all of it is. The outside of a sample is no gap: its outline helps the fit */
  fixedMask?: Float32Array | null;
  movingMask?: Float32Array | null;
}
/** `layers`: pictures of the same two planes (stains, depths) that share one transform. */
export interface Pair {
  w: number;
  h: number;
  mw: number;
  mh: number;
  layers: Layer[];
}
/**
 * From a place in the fixed picture to the same place in the moving one: `[a, b, c, d, e, f]`, X' = aX + bY + c, Y' = dX + eY + f. Both run
 * from -1 at the middle of the first pixel to 1 at the middle of the last one.
 */
export type Six = readonly number[];
export const STILL: Six = [1, 0, 0, 0, 1, 0];

export interface FitOptions {
  /** the pictures are made this many times smaller, one size after the other */
  scales: readonly number[];
  /** steps at most, for each size */
  steps: readonly number[];
  /** how far one step goes, in the units of `Six` */
  rate: number;
  /** the side of the window in which the pictures are compared, in pixels; odd */
  window: number;
  /** the fit of a size ends when the score changed by less than this, 10 steps in a row */
  tolerance: number;
}
export const FIT: FitOptions = { scales: [16, 8, 4], steps: [200, 150, 50], rate: 0.0015, window: 9, tolerance: 1e-5 };
export const CALM = 10;

/** A picture made smaller: its values where there is data, and how much of each pixel is data. */
export interface Small {
  w: number;
  h: number;
  v: Float32Array;
  m: Float32Array;
}
/** For each of `N` places spread over `n` pixels: the first pixel that counts, and the weights of it and those after it. */
function weights(n: number, N: number, sigma: number): { first: number; w: Float64Array }[] {
  const r = Math.max(1, Math.round(2 * sigma));
  const bell = Float64Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  const add = (to: Float64Array, first: number, at: number, by: number) => {
    // near the border only the pixels inside count
    const [lo, hi] = [Math.max(0, at - r), Math.min(n - 1, at + r)];
    let sum = 0;
    for (let i = lo; i <= hi; i++) sum += bell[i - at + r]!;
    for (let i = lo; i <= hi; i++) to[i - first]! += (by * bell[i - at + r]!) / sum;
  };
  return Array.from({ length: N }, (_, k) => {
    const x = (k * (n - 1)) / (N - 1);
    const at = Math.min(Math.floor(x), n - 2);
    const first = Math.max(0, at - r);
    const w = new Float64Array(Math.min(n - 1, at + 1 + r) - first + 1);
    add(w, first, at, 1 - (x - at));
    add(w, first, at + 1, x - at);
    return { first, w };
  });
}
/** A picture `f` times smaller: each pixel is a mean over the data around it. */
export function smaller(v: Float32Array, mask: Float32Array | null | undefined, w: number, h: number, f: number): Small {
  const W = Math.max(8, Math.round(w / f));
  const H = Math.max(8, Math.round(h / f));
  const [cols, rows] = [weights(w, W, f / 2), weights(h, H, f / 2)];
  const [out, m] = [new Float32Array(W * H), new Float32Array(W * H)];
  const [line, had] = [new Float64Array(w), new Float64Array(w)];
  rows.forEach((r, y) => {
    line.fill(0);
    had.fill(0);
    r.w.forEach((k, j) => {
      const o = (r.first + j) * w;
      for (let x = 0; x < w; x++) {
        const there = mask ? k * mask[o + x]! : k;
        line[x]! += there * v[o + x]!;
        had[x]! += there;
      }
    });
    cols.forEach((c, x) => {
      let [s, t] = [0, 0];
      for (let j = 0; j < c.w.length; j++) {
        s += c.w[j]! * line[c.first + j]!;
        t += c.w[j]! * had[c.first + j]!;
      }
      m[y * W + x] = t;
      out[y * W + x] = t > 0.05 ? s / t : 0;
    });
  });
  return { w: W, h: H, v: out, m };
}
/** Both pictures of a layer at one size: the pixels of the moving one get about as large as those of the fixed one. */
export function sized(p: Pair, l: Layer, f: number): { f: Small; m: Small } {
  const by = Math.max(1, Math.min(p.mw / p.w, p.mh / p.h));
  return { f: smaller(l.fixed, l.fixedMask, p.w, p.h, f), m: smaller(l.moving, l.movingMask, p.mw, p.mh, f * by) };
}
