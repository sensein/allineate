// Which images are side by side, and where each view looks (issue #280): the part a link or a project file keeps. A view
// of a stack names its image by its number (`plane`); a view of a sample with stains names it by its role (view-set.ts, issue #306). Pure.
import { invert, apply, matrixOf, partsOf, type ImageSize, type Laid, type Pose } from './align.js';

/** A place in the common plane (um) and the zoom (um per screen pixel). */
export interface Place {
  x: number;
  y: number;
  um: number;
  /** depth (um), where the images are volumes in one space */
  z?: number;
}
export interface ViewSpec {
  /** which image of the stack */
  plane: number;
  /** let go: it looks here, whatever the others do */
  own?: Place;
}
export interface Arrangement {
  views: ViewSpec[];
  /** where the linked views look; left out: where the viewer is */
  at?: Place;
  active: number;
  /** false: shapes of other images are not drawn */
  outlines?: boolean;
}
export const MAX_VIEWS = 4;

const obj = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
export function readPlace(x: unknown): Place | undefined {
  const o = obj(x);
  const ok = [o.x, o.y, o.um].every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e9);
  if (!ok || !((o.um as number) > 1e-6)) return undefined;
  const z = typeof o.z === 'number' && Number.isFinite(o.z) && Math.abs(o.z) < 1e9 ? { z: o.z } : {};
  return { x: o.x as number, y: o.y as number, um: o.um as number, ...z };
}
/** an arrangement from a link or a file, for a stack of `planes` images; null when it is not one */
export function readArrangement(x: unknown, planes: number): Arrangement | null {
  const o = obj(x);
  const views = (Array.isArray(o.views) ? o.views : []).slice(0, MAX_VIEWS).flatMap((v): ViewSpec[] => {
    const { plane, own } = obj(v);
    if (!Number.isInteger(plane) || (plane as number) < 0 || (plane as number) >= planes) return [];
    const p = readPlace(own);
    return [{ plane: plane as number, ...(p ? { own: p } : {}) }];
  });
  if (!views.length) return null;
  const at = readPlace(o.at);
  const active = Number.isInteger(o.active) && (o.active as number) >= 0 && (o.active as number) < views.length ? (o.active as number) : 0;
  return { views, active, ...(at ? { at } : {}), ...(o.outlines === false ? { outlines: false } : {}) };
}

/** Neuroglancer's view of an image that lies in the common plane as `pose` says: the pixel in the middle, the turn, pixels per screen pixel. */
export interface PlaneCamera {
  x: number;
  y: number;
  turn: [number, number, number, number];
  zoom: number;
}
export function cameraFor(im: ImageSize, pose: Pose, laid: Laid | undefined, at: Place): PlaneCamera {
  const [x, y] = apply(invert(pose), [at.x, at.y]);
  // the view turns against the image; a mirrored image is seen from behind (half a turn about the axis down the screen)
  const { turn, mirror } = partsOf(laid?.m);
  const half = (-turn * Math.PI) / 360;
  const [s, c] = [Math.sin(half), Math.cos(half)];
  return { x, y, turn: mirror ? [s, c, 0, 0] : [0, 0, s, c], zoom: at.um / unit(im, laid) };
}
/** um of the common plane that one of Neuroglancer's steps in the plane stands for: its smaller pixel side */
const unit = (im: ImageSize, laid: Laid | undefined) => partsOf(laid?.m).scale * Math.min(...im.um);
export function placeOf(im: ImageSize, pose: Pose, laid: Laid | undefined, c: Pick<PlaneCamera, 'x' | 'y' | 'zoom'>): Place {
  const [x, y] = apply(pose, [c.x, c.y]);
  return { x, y, um: c.zoom * unit(im, laid) };
}

/**
 * From the common plane to the pixels of a view, whose middle is at `mid` and shows `at`. A view turns, mirrors, and sizes its image but does not
 * stretch it: where the alignment does, places away from the middle are drawn where the image of this view has them.
 */
export function toView(laid: Laid | undefined, at: Place, [cx, cy]: readonly [number, number]): Pose {
  const [a, b, c, d] = laid?.m ?? [1, 0, 0, 1];
  const v = matrixOf(partsOf(laid?.m));
  const k = 1 / ((a * d - b * c) * at.um);
  const p = { a: k * (v[0] * d - v[2] * b), b: k * (v[1] * d - v[3] * b), c: k * (v[2] * a - v[0] * c), d: k * (v[3] * a - v[1] * c) };
  return { ...p, x: cx - p.a * at.x - p.c * at.y, y: cy - p.b * at.x - p.d * at.y };
}

/** a round length for a scale bar of at most `px` screen pixels, and its text */
export function scaleBar(um: number, px: number): { px: number; text: string } {
  const max = um * px;
  const ten = 10 ** Math.floor(Math.log10(max));
  const v = [5, 2, 1].map((k) => k * ten).find((k) => k <= max * (1 + 1e-9)) ?? ten;
  const n = (q: number) => String(+q.toPrecision(3));
  return { px: v / um, text: v >= 1000 ? `${n(v / 1000)} mm` : v < 1 ? `${n(v * 1000)} nm` : `${n(v)} µm` };
}
