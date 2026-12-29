// Goes to a point in an image that has just been opened: from the stack to a slab (stack-chip.ts), and from the map to a section (piece-map.ts).
import type { ViewerCore } from '@allineate/core';
import type { Point } from './in-stack.js';

const XYZ = ['x', 'y', 'z'];
export const xyz = (c: ViewerCore, p: ArrayLike<number>): Point | null => {
  const names = c.dimensionNames();
  const at = XYZ.map((n) => p[names.indexOf(n)]);
  return at.every((v) => Number.isFinite(v)) ? (at as Point) : null;
};
/** the page that the viewer draws in */
export const pageOf = (c: ViewerCore) => {
  const [panel] = c.viewer.display.panels;
  return (panel?.element as HTMLElement | undefined)?.ownerDocument;
};
/** what a function that can wait gives as soon as it does not wait any more: the image on screen, and its viewer */
export async function until<T>(f: () => T | null | false): Promise<T | null> {
  for (let i = 0; i < 600; i++) {
    const got = f();
    if (got) return got;
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}
/** `now`: the viewer on screen, `its` when nothing else was opened. The viewer sets its own first place late, once it knows the image: ours holds
 * when it stays for a while */
export async function goTo(its: ViewerCore, now: () => ViewerCore | null, to: Point): Promise<void> {
  let held = 0;
  let moved = false; // the person goes on by themselves
  const theirs = pageOf(its);
  const stop = () => (moved = true);
  const how = ['pointerdown', 'wheel', 'keydown'];
  for (const e of how) theirs?.addEventListener(e, stop, { capture: true, passive: true });
  await until(() => {
    if (moved) return true;
    const c = now();
    const at = c && xyz(c, c.position());
    if (at?.every((v, i) => Math.abs(v - to[i]!) < 1)) return ++held > 10;
    held = 0;
    c?.moveTo({ x: to[0], y: to[1], z: to[2] });
    return false;
  });
  for (const e of how) theirs?.removeEventListener(e, stop, { capture: true });
}
