// Auto (issue #545): the black point, white point and gamma with which the tissue in view fills the range from black to white most evenly.
// One rule for every image: it knows values, not what they are of. It measures and changes nothing.

const LEVELS = 16;
/** share of the pixels that may be quite black or quite white, together */
const CLIPPED = 0.03;
/** pixels that are looked at; more do not change the answer */
const SAMPLES = 2048;
/** the valley between the empty part and the tissue, as a part of the lower of its two sides: up to the first they are apart, up to the second roughly */
const CLEAR = 0.18;
const ROUGH = 0.5;
/** the part of the values that ends below black, or above white; null: a little room on that side, for images with few different values */
const PARTS = [null, 0, 0.0025, 0.005, 0.01, 0.015, 0.02, 0.03];
const GAMMAS = Array.from({ length: 21 }, (_, i) => Math.round(0.4 * 7.5 ** (i / 20) * 100) / 100); // 0.4 to 3

/**
 * How evenly gray values (0 to 1) fill the range from black to white: 1 when each of 16 equal steps holds the same share, 1/16 when all
 * are in one step. This is the number that Auto makes as large as it can.
 */
export function evenness(gray: ArrayLike<number>): number {
  const n = new Float64Array(LEVELS);
  for (let i = 0; i < gray.length; i++) n[Math.min(LEVELS - 1, Math.max(0, Math.floor(gray[i]! * LEVELS)))]!++;
  return n.reduce((t, k) => t + Math.min(k / gray.length, 1 / LEVELS), 0);
}
/** the share of gray values that are quite black or quite white */
export function clipped(gray: ArrayLike<number>): number {
  let k = 0;
  for (let i = 0; i < gray.length; i++) if (gray[i]! <= 0.01 || gray[i]! >= 0.99) k++;
  return k / gray.length;
}

/**
 * The value that parts the empty part of a plane from its tissue: a valley between two groups of values. Of several, the one that parts the
 * values best. `bright`: the empty part is the bright one (glass). `next`: the valley next to the empty part, for a section on glass, where
 * gray and white matter are two groups as well. `clear`: hardly any value lies between them. Null: they can't be told apart.
 */
export function tissueEdge(
  values: ArrayLike<number>,
  o: { bright?: boolean; next?: boolean } = {},
): { edge: number; clear: boolean } | null {
  const v = Float64Array.from(values).sort();
  if (v.length < 1000) return null;
  const [lo, hi] = [v[Math.floor(0.001 * v.length)]!, v[Math.floor(0.999 * v.length)]!];
  if (!(hi > lo)) return null;
  const BINS = 200;
  const h = new Float64Array(BINS);
  const at = (b: number) => lo + ((b + 0.5) / BINS) * (hi - lo);
  for (const x of v) if (x >= lo && x <= hi) h[Math.min(BINS - 1, Math.floor(((x - lo) / (hi - lo)) * BINS))]!++;
  if (o.bright) h.reverse();
  const n = h.reduce((t, k) => t + k, 0);
  const smooth = Array.from(h, (_, b) => {
    let [t, w] = [0, 0];
    for (let d = -9; d <= 9; d++) {
      const g = Math.exp(-(d * d) / 18);
      t += g * (h[Math.min(BINS - 1, Math.max(0, b + d))] ?? 0);
      w += g;
    }
    return t / w;
  });
  const all = h.reduce((t, k, b) => t + k * b, 0);
  let found: { cut: number; clear: boolean; apart: number } | null = null;
  let [below, sum] = [h[0]!, 0];
  for (let b = 1; b < BINS - 1; b++) {
    below += h[b]!;
    sum += h[b]! * b;
    if (Math.min(below, n - below) < 0.03 * n || smooth[b]! > smooth[b - 1]! || smooth[b]! >= smooth[b + 1]!) continue;
    const depth = smooth[b]! / Math.min(Math.max(...smooth.slice(0, b)), Math.max(...smooth.slice(b)));
    if (depth > ROUGH) continue;
    const clear = depth <= CLEAR;
    const apart = below * (n - below) * (sum / below - (all - sum) / (n - below)) ** 2;
    if (!found || (clear && !found.clear) || (clear === found.clear && !o.next && apart > found.apart)) found = { cut: b, clear, apart };
  }
  return found && { edge: at(o.bright ? BINS - 1 - found.cut : found.cut), clear: found.clear };
}

export interface Range {
  black: number;
  white: number;
  gamma: number;
}
/** how bright a value is drawn */
export const drawn = (v: number, r: Range): number => Math.min(1, Math.max(0, (v - r.black) / (r.white - r.black))) ** r.gamma;

/**
 * What Auto sets, and whether that is from the tissue alone or from everything in view, since the two can't be told apart. `same`: the range
 * that is shown now is better, and stays.
 */
export type Auto = Range & { of: 'tissue' | 'view' | 'same' };
/**
 * The range with which the tissue in view fills the grays most evenly, or null when hardly any is in view.
 * - `seen`: the values in view that black and white point count, one per pixel; without the places that hold no image.
 * - `plane`: those of the whole plane, coarser: a view may hold tissue only, so the empty part is found there. Null: `seen` is all tissue.
 * - `gray`: how bright pixel `i` of `seen` is drawn with a range; left out for an image with one channel.
 * - `top`: the brightest color of each pixel of `seen`. Black and white point act on each color, so it is the first that reaches white, and the
 *   hue changes from there on: white is chosen from it.
 * - `narrow`: black and white stay at least this far apart.
 * - `now`: the range that is shown now. It stays when the tissue is more even with it than with any that Auto may set.
 */
export function autoLook(
  seen: ArrayLike<number>,
  plane: ArrayLike<number> | null,
  o: {
    gray?: (i: number, r: Range) => number;
    top?: ArrayLike<number>;
    narrow?: number;
    bright?: boolean;
    next?: boolean;
    now?: Range | undefined;
  } = {},
): Auto | null {
  const parted = plane && tissueEdge(plane, o);
  const tissue = (v: number) => !parted || (o.bright ? v < parted.edge : v > parted.edge);
  // where the empty part is not clearly apart, faint tissue may lie below the edge: none of it may be lost, but the tissue above it counts
  const counts: number[] = [];
  for (let i = 0; i < seen.length; i++) if (!parted?.clear || tissue(seen[i]!)) counts.push(i);
  if (counts.length < Math.max(100, 0.02 * seen.length)) return null;
  const step = Math.ceil(counts.length / SAMPLES);
  const pick = counts.filter((_, k) => k % step === 0);
  const sure = pick.map((i) => tissue(seen[i]!));
  if (sure.filter(Boolean).length < 50) return null;
  const top = o.top ?? seen;
  const at = (v: ArrayLike<number>) => {
    const sorted = Float64Array.from(counts, (i) => v[i]!).sort();
    return (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
  };
  const [dim, bright] = [at(seen), at(top)];
  const [low, high] = [dim(PARTS[2]!), bright(1 - PARTS[2]!)]; // without single pixels that are far off
  const room = 0.02 * (high - low);
  const gray = o.gray ?? ((i, r) => drawn(seen[i]!, r));
  let best: (Auto & { even: number }) | null = null;
  for (const dark of PARTS)
    for (const light of PARTS) {
      if ((dark ?? 0) + (light ?? 0) > CLIPPED) continue;
      const black = dark === null ? Math.max(Math.min(0, low), low - room) : dim(dark);
      const white = Math.max(light === null ? high + room : bright(1 - light), black + (o.narrow ?? 0));
      if (!(white > black)) continue;
      for (const gamma of GAMMAS) {
        const out = pick.map((i) => gray(i, { black, white, gamma }));
        const ends = pick.map((i, k) => (top[i]! >= white ? 1 : out[k]!));
        const mine = <T>(v: T[]) => v.filter((_, k) => sure[k]);
        if (Math.max(clipped(ends), clipped(mine(ends))) > CLIPPED) continue;
        const even = evenness(mine(out));
        if (!best || even > best.even) best = { black, white, gamma, even, of: parted?.clear || !plane ? 'tissue' : 'view' };
      }
    }
  const { now } = o;
  if (best && now) {
    const out = pick.map((i) => gray(i, now)).filter((_, k) => sure[k]);
    if (evenness(out) > best.even) return { black: now.black, white: now.white, gamma: now.gamma, of: 'same' };
  }
  return best && { black: best.black, white: best.white, gamma: best.gamma, of: best.of };
}
/** The same for a gray image. Zero often stands for "no data" around a sample; when it is common, all the rest is tissue. */
export function grayAuto(seen: ArrayLike<number>, plane: ArrayLike<number>, now?: Range): Auto | null {
  const some = (v: ArrayLike<number>) => Float64Array.from(v).filter((x) => Number.isFinite(x) && x !== 0);
  const masked = (v: ArrayLike<number>) => v.length - some(v).length > 0.02 * v.length;
  return masked(plane) ? autoLook(some(seen), null, { now }) : autoLook(masked(seen) ? some(seen) : seen, plane, { now });
}
