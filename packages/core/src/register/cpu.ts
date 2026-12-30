// The fit of two pictures (pair.ts) on the CPU: used where the browser has no WebGPU, and to measure how good a fit is. The same steps as
// gpu.ts. Pure.
import { CALM, FIT, sized, STILL, type FitOptions, type Pair, type Six, type Small } from './pair.js';

interface Level {
  f: Small;
  m: Small;
  /** per pixel of the fixed picture: the moving one there, whether both have data, and how it changes in x and y */
  at: Float32Array;
  has: Float32Array;
  gx: Float32Array;
  gy: Float32Array;
  /** sums over the window */
  s: Float32Array[];
  tmp: Float32Array;
  col: Float64Array;
}
function level(f: Small, m: Small): Level {
  const n = f.w * f.h;
  const a = () => new Float32Array(n);
  return { f, m, at: a(), has: a(), gx: a(), gy: a(), s: Array.from({ length: 6 }, a), tmp: a(), col: new Float64Array(f.w) };
}
/** each pixel gets the sum over the window around it: running sums, in place */
function windowSums(a: Float32Array, w: number, h: number, r: number, tmp: Float32Array, col: Float64Array): void {
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let s = 0;
    for (let x = 0; x < Math.min(r, w); x++) s += a[o + x]!;
    for (let x = 0; x < w; x++) {
      if (x + r < w) s += a[o + x + r]!;
      tmp[o + x] = s;
      if (x - r >= 0) s -= a[o + x - r]!;
    }
  }
  col.fill(0);
  for (let y = 0; y < Math.min(r, h); y++) for (let x = 0; x < w; x++) col[x]! += tmp[y * w + x]!;
  for (let y = 0; y < h; y++) {
    const o = y * w;
    if (y + r < h) for (let x = 0, q = (y + r) * w; x < w; x++, q++) col[x]! += tmp[q]!;
    for (let x = 0; x < w; x++) a[o + x] = col[x]!;
    if (y - r >= 0) for (let x = 0, q = (y - r) * w; x < w; x++, q++) col[x]! -= tmp[q]!;
  }
}
/** a pixel counts when more than half of it is data */
const sure = (v: number): number => (v < 0.5 ? 0 : v > 1 ? 1 : 2 * v - 1);
/** beyond the middle of the last pixel by this much still counts as on it: rounding is then the same on CPU and GPU */
export const EDGE = 0.01;
export const TINY = 1e-5;
/** a window counts when this part of it is data */
export const PART = 0.3;

/** How well the pictures agree with the moving one at `t`: 0 to 1, the mean over the pixels that have data in both; and their number. */
function measure(L: Level, t: Six, window: number): { score: number; count: number } {
  const { w, h } = L.f;
  const [n, mw, mh, r] = [w * h, L.m.w, L.m.h, window >> 1];
  const [hx, hy] = [(mw - 1) / 2, (mh - 1) / 2];
  const { v: fv, m: fm } = L.f;
  const { v: mv, m: mm } = L.m;
  const [s, p, q, pp, qq, pq] = L.s as [Float32Array, Float32Array, Float32Array, Float32Array, Float32Array, Float32Array];
  for (let y = 0, i = 0; y < h; y++) {
    const Y = (2 * y) / (h - 1) - 1;
    for (let x = 0; x < w; x++, i++) {
      const X = (2 * x) / (w - 1) - 1;
      let a = (t[0]! * X + t[1]! * Y + t[2]! + 1) * hx;
      let b = (t[3]! * X + t[4]! * Y + t[5]! + 1) * hy;
      if (!(a >= -EDGE && b >= -EDGE && a <= mw - 1 + EDGE && b <= mh - 1 + EDGE) || fm[i]! < 0.5) {
        L.at[i] = L.has[i] = L.gx[i] = L.gy[i] = 0;
        for (const z of L.s) z[i] = 0;
        continue;
      }
      a = Math.min(mw - 1, Math.max(0, a));
      b = Math.min(mh - 1, Math.max(0, b));
      const [x0, y0] = [Math.min(a | 0, mw - 2), Math.min(b | 0, mh - 2)];
      const [u, k, j] = [a - x0, b - y0, y0 * mw + x0];
      const [v00, v01, v10, v11] = [mv[j]!, mv[j + 1]!, mv[j + mw]!, mv[j + mw + 1]!];
      const c = sure((1 - k) * ((1 - u) * mm[j]! + u * mm[j + 1]!) + k * ((1 - u) * mm[j + mw]! + u * mm[j + mw + 1]!)) * sure(fm[i]!);
      const v = (1 - k) * ((1 - u) * v00 + u * v01) + k * ((1 - u) * v10 + u * v11);
      const f = fv[i]!;
      L.at[i] = v;
      L.has[i] = c;
      L.gx[i] = (1 - k) * (v01 - v00) + k * (v11 - v10);
      L.gy[i] = (1 - u) * (v10 - v00) + u * (v11 - v01);
      s[i] = c;
      p[i] = c * v;
      q[i] = c * f;
      pp[i] = c * v * v;
      qq[i] = c * f * f;
      pq[i] = c * v * f;
    }
  }
  for (const z of L.s) windowSums(z, w, h, r, L.tmp, L.col);
  let [score, count] = [0, 0];
  const least = PART * window * window;
  for (let i = 0; i < n; i++) {
    if (s[i]! < least || L.has[i]! < 0.5) {
      s[i] = p[i] = q[i] = 0;
      continue;
    }
    const k = 1 / s[i]!;
    const [a, b] = [p[i]! * k, q[i]! * k];
    const c = pq[i]! * k - a * b;
    const va = Math.max(pp[i]! * k - a * a, TINY);
    const vb = Math.max(qq[i]! * k - b * b, TINY);
    const [top, low] = [c * c + TINY, va * vb + TINY];
    score += top / low;
    count++;
    // what a change of each of the three sums would do to the score
    s[i] = (k * (2 * top * a * vb - 2 * c * b * low)) / (low * low);
    p[i] = (-k * top * vb) / (low * low);
    q[i] = (2 * k * c) / low;
  }
  return { score: score / Math.max(count, 1), count };
}
/** adds to `g` how the score of `measure` just before grows with each of the six numbers */
function slope(L: Level, count: number, window: number, by: number, g: Float64Array): void {
  const { w, h } = L.f;
  const [s, p, q] = L.s as [Float32Array, Float32Array, Float32Array];
  for (const z of [s, p, q]) windowSums(z, w, h, window >> 1, L.tmp, L.col);
  const k = by / Math.max(count, 1);
  const [hx, hy] = [((L.m.w - 1) / 2) * k, ((L.m.h - 1) / 2) * k];
  for (let y = 0, i = 0; y < h; y++) {
    let [a, b, ax, bx] = [0, 0, 0, 0];
    for (let x = 0; x < w; x++, i++) {
      const v = L.has[i]! * (s[i]! + 2 * L.at[i]! * p[i]! + L.f.v[i]! * q[i]!);
      const X = (2 * x) / (w - 1) - 1;
      const [u, t] = [v * L.gx[i]!, v * L.gy[i]!];
      a += u;
      b += t;
      ax += u * X;
      bx += t * X;
    }
    const Y = (2 * y) / (h - 1) - 1;
    g[0]! += ax * hx;
    g[1]! += a * Y * hx;
    g[2]! += a * hx;
    g[3]! += bx * hy;
    g[4]! += b * Y * hy;
    g[5]! += b * hy;
  }
}

/** The score at several places, at the finest size of the fit; `part`: how much of the fixed picture had a partner there. */
export function scores(p: Pair, at: readonly Six[], o: FitOptions = FIT): { score: number; part: number }[] {
  const f = Math.min(...o.scales);
  const all = p.layers.map((l) => sized(p, l, f)).map((q) => level(q.f, q.m));
  return at.map((t) => {
    const each = all.map((L) => measure(L, t, o.window));
    const mean = (g: (q: { score: number; count: number }, L: Level) => number) =>
      each.reduce((a, q, i) => a + g(q, all[i]!), 0) / each.length;
    return { score: mean((q) => q.score), part: mean((q, L) => q.count / (L.f.w * L.f.h)) };
  });
}
/** Lays the moving picture on the fixed one. `told`: hears which part of the steps is done, 0 to 1. */
export function fitOnCpu(p: Pair, start: Six = STILL, o: FitOptions = FIT, told: (done: number) => void = () => {}): Six {
  const t = Float64Array.from(start);
  const all = o.steps.reduce((a, b) => a + b, 0);
  let before = 0;
  o.scales.forEach((f, k) => {
    const levels = p.layers.map((l) => sized(p, l, f)).map((q) => level(q.f, q.m));
    const [g, m, v] = [new Float64Array(6), new Float64Array(6), new Float64Array(6)];
    let [old, calm] = [1e9, 0];
    for (let i = 0; i < o.steps[k]!; i++) {
      g.fill(0);
      let score = 0;
      for (const L of levels) {
        const q = measure(L, t as unknown as Six, o.window);
        score += q.score / levels.length;
        slope(L, q.count, o.window, 1 / levels.length, g);
      }
      const [b1, b2] = [1 - 0.9 ** (i + 1), 1 - 0.999 ** (i + 1)];
      for (let j = 0; j < 6; j++) {
        m[j] = 0.9 * m[j]! + 0.1 * g[j]!;
        v[j] = 0.999 * v[j]! + 0.001 * g[j]! * g[j]!;
        t[j]! += (o.rate * (m[j]! / b1)) / (Math.sqrt(v[j]! / b2) + 1e-12);
      }
      calm = Math.abs(score - old) < o.tolerance ? calm + 1 : 0;
      old = score;
      if (calm >= CALM) break;
      if (i % 10 === 9) told((before + i + 1) / all);
    }
    before += o.steps[k]!;
    told(before / all);
  });
  return [...t];
}
