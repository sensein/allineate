// The points a person places to lay one image on another (issue #280): numbered pairs, one place in each image. Pure: every step gives a new
// state, so that a step can be taken back.
import type { XY } from './align.js';

export type Side = 'own' | 'other';
/** pixels of the image that is laid, and of the one it is laid on; the k-th of one belongs to the k-th of the other */
export interface Match {
  readonly own: readonly XY[];
  readonly other: readonly XY[];
}
export const NO_POINTS: Match = { own: [], other: [] };
export const MAX_PAIRS = 6;
const partner = (s: Side): Side => (s === 'own' ? 'other' : 'own');

/** pairs with a point in both images */
export const pairsOf = (m: Match): number => Math.min(m.own.length, m.other.length);
/** which image the next point belongs to (null: either one starts a pair, or all are placed), and its number */
export function nextPoint(m: Match): { side: Side | null; number: number; full: boolean } {
  const n = pairsOf(m);
  const side = m.own.length > n ? 'other' : m.other.length > n ? 'own' : null;
  return { side, number: n + 1, full: !side && n >= MAX_PAIRS };
}
/** A point placed in one image. When its partner is still missing it is placed again. */
export function placed(m: Match, side: Side, p: XY): Match {
  const n = pairsOf(m);
  if (m[side].length > n) return { ...m, [side]: [...m[side].slice(0, n), p] };
  return nextPoint(m).full ? m : { ...m, [side]: [...m[side], p] };
}
export const movedPoint = (m: Match, side: Side, k: number, p: XY): Match => ({ ...m, [side]: m[side].map((q, i) => (i === k ? p : q)) });
/** without a pair: a point is of no use without its partner */
export const withoutPair = (m: Match, k: number): Match => ({
  own: m.own.filter((_, i) => i !== k),
  other: m.other.filter((_, i) => i !== k),
});
export { partner };
