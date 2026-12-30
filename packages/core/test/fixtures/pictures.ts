// Made-up pictures for the alignment by software: a slice with folds, and the same one moved by a known transform.
import type { Pair, Six } from '../../src/register/pair.js';

/** the transform of the fit for a turn (degrees), a stretch in x and y, and a move, in halves of the picture */
export function answer(turn: number, sx: number, sy: number, dx: number, dy: number): Six {
  const t = (turn * Math.PI) / 180;
  return [Math.cos(t) * sx, -Math.sin(t) * sy, dx, Math.sin(t) * sx, Math.cos(t) * sy, dy];
}
const back = ([a, b, c, d, e, f]: Six): ((X: number, Y: number) => [number, number]) => {
  const D = a! * e! - b! * d!;
  return (X, Y) => [(e! * (X - c!) - b! * (Y - f!)) / D, (a! * (Y - f!) - d! * (X - c!)) / D];
};
/** `place`: the picture is the moving one, whose place (X, Y) shows what the fixed one shows at the way back; `other`: another contrast */
export function picture(w: number, h: number, o: { place?: Six; other?: boolean }): Float32Array {
  const from = o.place ? back(o.place) : (X: number, Y: number): [number, number] => [X, Y];
  return Float32Array.from({ length: w * h }, (_, i) => {
    const [x, y] = from((2 * (i % w)) / (w - 1) - 1, (2 * Math.floor(i / w)) / (h - 1) - 1);
    const r = Math.hypot(x / 0.75, y / 0.68) + 0.05 * Math.sin(5 * Math.atan2(y, x) + 1);
    if (r > 1) return 0;
    const inner = r + 0.12 * Math.sin(9 * Math.atan2(y, x + 0.1)) * r < 0.7;
    const grain = 0.08 * Math.sin(31 * x + 5 * Math.sin(7 * y)) * Math.cos(27 * y - 3 * x) + 0.05 * Math.sin(13 * x * y + 11 * x);
    const hole = Math.hypot(x - 0.12, (y + 0.1) / 1.6) < 0.09;
    const v = hole ? 0.1 : (inner ? 0.75 : 0.45) + grain;
    return o.other ? 1 - 0.8 * v : v;
  });
}
/** the largest distance between two transforms over the fixed picture, in pixels of the moving one */
export const worst = (a: Six, b: Six, p: Pick<Pair, 'mw' | 'mh'>): number =>
  Math.max(
    ...[-1, 1].flatMap((X) =>
      [-1, 1].map((Y) => {
        const d = a.map((v, i) => v - b[i]!);
        return Math.hypot(((d[0]! * X + d[1]! * Y + d[2]!) * (p.mw - 1)) / 2, ((d[3]! * X + d[4]! * Y + d[5]!) * (p.mh - 1)) / 2);
      }),
    ),
  );
