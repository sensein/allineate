// Typed Neuroglancer view state: the subset of `viewer.state.toJSON()` the app reads and writes. Pure (no DOM, no viewer).
import type { LayerSpec } from './layers.js';

/** A coordinate-space entry: [scale, unit], e.g. [2.56e-6, 'm'] (Neuroglancer's `dimensions` values). */
export type DimensionSpec = [number, string];
/** Global coordinate space, in the viewer's own dimension order (the zarr state is t, z, y, x; a virtual volume x, y, z). */
export type Dimensions = Record<string, DimensionSpec>;

/** The parts of a Neuroglancer state the app uses; other keys are kept as they are. */
export interface ViewState {
  dimensions?: Dimensions;
  /** global voxel coordinates, one entry per dimension in `dimensions` order */
  position?: number[];
  /** voxels of the first display dimension per CSS pixel in a cross-section panel */
  crossSectionScale?: number;
  projectionScale?: number;
  layout?: string | Record<string, unknown>;
  displayDimensions?: string[];
  layers?: LayerSpec[];
  selectedLayer?: { visible?: boolean; layer?: string; [k: string]: unknown };
  showDefaultAnnotations?: boolean;
  [key: string]: unknown;
}

/** Index of x, y and z in the dimension order of a state (-1 when absent). */
export interface AxisIndex {
  x: number;
  y: number;
  z: number;
}

export function axisIndex(dims: Dimensions | undefined): AxisIndex {
  const k = Object.keys(dims ?? {});
  return { x: k.indexOf('x'), y: k.indexOf('y'), z: k.indexOf('z') };
}

/**
 * A key that changes when the person moves the view: position, zoom, layout and the names of the layers that are not
 * ignored (the app's own result layers are ignored, so writing them does not count as a view change).
 */
export function viewKey(state: ViewState, ignoreLayer: (name: string) => boolean = () => false): string {
  const names = (state.layers ?? []).filter((l) => !ignoreLayer(l.name)).map((l) => l.name);
  return JSON.stringify([state.position, state.crossSectionScale, state.layout, names]);
}

/** Deep copy through JSON (states are JSON by construction). */
export const cloneState = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** Voxels of x per screen pixel. Neuroglancer's zoom counts the smallest voxel side of the axes on display, which need not be that of x. */
export function xPerPixel(state: ViewState, zoom = state.crossSectionScale ?? 1): number {
  const d = state.dimensions ?? {};
  const shown = Array.isArray(state.displayDimensions) ? state.displayDimensions : ['x', 'y', 'z'];
  const sides = shown.flatMap((k) => (d[k]?.[0] ? [d[k][0]] : []));
  return sides.length && d.x?.[0] ? (zoom * Math.min(...sides)) / d.x[0] : zoom;
}

const VIEW_NORMAL: Record<string, [number, number, number]> = { xy: [0, 0, 1], xz: [0, 1, 0], yz: [1, 0, 0] };
/**
 * The axis that the plane on screen is square to: x, y or z, also when the view is turned by quarter turns; null when the plane is cut
 * at an angle. A layout with more than one panel counts by its first, x-y.
 */
export function cutAxis(state: ViewState): 'x' | 'y' | 'z' | null {
  const [a, b, c] = VIEW_NORMAL[typeof state.layout === 'string' ? state.layout : 'xy'] ?? VIEW_NORMAL.xy!;
  const q = state.crossSectionOrientation;
  const [x, y, z, w] = Array.isArray(q) && q.length === 4 && q.every(Number.isFinite) ? (q as number[]) : [0, 0, 0, 1];
  // the normal turned by the quaternion: v + 2 q x (q x v + w v)
  const [p, r, s] = [y! * c - z! * b + w! * a, z! * a - x! * c + w! * b, x! * b - y! * a + w! * c];
  const n = [a + 2 * (y! * s - z! * r), b + 2 * (z! * p - x! * s), c + 2 * (x! * r - y! * p)];
  const i = n.findIndex((v) => Math.abs(v) > 0.9995);
  const names = Array.isArray(state.displayDimensions) && state.displayDimensions.length === 3 ? state.displayDimensions : ['x', 'y', 'z'];
  const name = i < 0 ? undefined : names[i];
  return name === 'x' || name === 'y' || name === 'z' ? name : null;
}
