// Whether a fit found by software is used (issue #654): it must not have moved the image far, both images must still lie on each other, and
// they must agree better than before. Else the page says what is wrong and leaves the image where it is. Pure.
import type { Pair, Six } from './pair.js';

export interface Fitted {
  start: Six;
  found: Six;
  before: { score: number; part: number };
  after: { score: number; part: number };
}
/**
 * `jump`: part of the diagonal of the first picture; `turn`: degrees; `stretch`: at most this many times longer or shorter. `gain` keeps out
 * fits that found nothing. It cannot tell a wrong pair from a right one: of 60 pairs of slabs that do not belong together, the four of two slabs
 * that are neighbors gained .057 to .077 and pass (the others at most .017), and right pairs gained .037 and more. Macaque sections far apart pass,
 * too (up to .022). Whether two sections belong together is for the person to say.
 */
export const LIMITS = { jump: 0.25, turn: 25, stretch: 1.3, part: 0.6, gain: 0.018 };

/** what a transform does to the pixels: [[xx, xy], [yx, yy]] and the place of the middle */
function inPixels(t: Six, p: Pick<Pair, 'w' | 'h' | 'mw' | 'mh'>) {
  const [kx, ky] = [(p.mw - 1) / (p.w - 1), (p.mh - 1) / (p.h - 1)];
  const by = (p.h - 1) / (p.w - 1);
  return { m: [t[0]! * kx, (t[1]! * kx) / by, t[3]! * ky * by, t[4]! * ky], x: (t[2]! * (p.mw - 1)) / 2, y: (t[5]! * (p.mh - 1)) / 2 };
}
/** how far a fit moved the picture: at its corner that moved most (pixels), turned (degrees), and the two stretches */
export function moved(
  t: Six,
  start: Six,
  p: Pick<Pair, 'w' | 'h' | 'mw' | 'mh'>,
): { far: number; turn: number; stretch: [number, number] } {
  const [a, b] = [inPixels(t, p), inPixels(start, p)];
  const [p0, q0, r0, s0] = b.m as [number, number, number, number];
  const D = p0 * s0 - q0 * r0;
  const [i, j, k, l] = [s0 / D, -q0 / D, -r0 / D, p0 / D];
  const [m, n, o, q] = a.m as [number, number, number, number];
  // what comes on top of the start
  const [x, y, u, v] = [m * i + n * k, m * j + n * l, o * i + q * k, o * j + q * l];
  const [e, f] = [Math.hypot(x + v, u - y) / 2, Math.hypot(x - v, u + y) / 2];
  const [w, h] = [(p.w - 1) / 2, (p.h - 1) / 2];
  const far = Math.max(
    ...[-1, 1].flatMap((X) =>
      [-1, 1].map((Y) => Math.hypot((m - p0) * X * w + (n - q0) * Y * h + a.x - b.x, (o - r0) * X * w + (q - s0) * Y * h + a.y - b.y)),
    ),
  );
  return { far, turn: (Math.atan2(u - y, x + v) * 180) / Math.PI, stretch: [e + f, e - f] };
}
/** why this fit is not used, in words for the person; '' when it is. `kept`: it started from a fit of the software that the person kept */
export function notUsed(f: Fitted, p: Pick<Pair, 'w' | 'h' | 'mw' | 'mh'>, kept = false): string {
  const { far, turn, stretch } = moved(f.found, f.start, p);
  const wide = Math.max(...stretch, ...stretch.map((s) => 1 / Math.max(s, 1e-9)));
  const start = 'Lay the image roughly by hand first, then try again.';
  if (![far, turn, wide].every(Number.isFinite) || stretch[1] <= 0) return `No fit was found. ${start}`;
  if (f.after.part < LIMITS.part * f.before.part || f.after.part < 0.05)
    return `After the fit the images would hardly lie on each other. ${start}`;
  if (far > LIMITS.jump * Math.hypot(p.w, p.h) || Math.abs(turn) > LIMITS.turn || wide > LIMITS.stretch)
    return `The fit would move, turn, or stretch the image a lot, which is seldom right. ${start}`;
  if (f.after.score - f.before.score < LIMITS.gain && kept) return 'The images are aligned already, and no better fit was found.';
  if (f.after.score - f.before.score < LIMITS.gain)
    return far < 0.004 * Math.hypot(p.w, p.h)
      ? 'The images lie about as well already. No better place was found.'
      : 'The images agree hardly better after the fit. Look whether both show the same section.';
  return '';
}
