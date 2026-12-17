// Field of view of a cross-section panel, computed from the view state alone (no mouse events). Pure.
import { axisIndex, type ViewState } from './view.js';

/** Panel size in CSS pixels. */
export interface PanelSize {
  width: number;
  height: number;
}

/**
 * Field of view in global voxel coordinates (viewer dimension order): top-left and bottom-right corners, centre, and the
 * panel size in CSS pixels it was computed for.
 */
export interface Fov {
  tl: number[];
  br: number[];
  c: number[];
  w: number;
  h: number;
}

/**
 * Field of view from the state: `position` is the centre and `crossSectionScale` the voxels of x per CSS pixel; the extent
 * in y follows from the ratio of the x and y voxel sizes (the physical scale per pixel is isotropic).
 * Returns null when the state cannot give it: no x / y dimensions, the x-y plane is not displayed, or no position / zoom.
 */
export function fovFromState(state: ViewState, panel: PanelSize): Fov | null {
  const d = state.dimensions ?? {};
  const keys = Object.keys(d);
  const s = state.crossSectionScale;
  const pos = state.position;
  const { x: ix, y: iy } = axisIndex(d);
  const dispOk = Array.isArray(state.displayDimensions) ? state.displayDimensions.slice(0, 2).join() === 'x,y' : true;
  if (!pos || !(typeof s === 'number' && s > 0) || ix < 0 || iy < 0 || !dispOk || keys.length !== pos.length) return null;
  const dx = d.x?.[0];
  const dy = d.y?.[0];
  if (!dx || !dy) return null;
  const ex = s * panel.width;
  const ey = s * (dx / dy) * panel.height;
  const tl = pos.slice();
  const br = pos.slice();
  tl[ix] = (pos[ix] ?? 0) - ex / 2;
  br[ix] = (pos[ix] ?? 0) + ex / 2;
  tl[iy] = (pos[iy] ?? 0) - ey / 2;
  br[iy] = (pos[iy] ?? 0) + ey / 2;
  return { tl, br, c: pos.slice(), w: panel.width, h: panel.height };
}

/**
 * Field of view extrapolated from three probed positions: the centre `c` and the positions under the points a fraction
 * `inset` of the panel in from the top-left (`a`) and bottom-right (`b`) corners (the mouse-hover fallback).
 */
export function fovFromProbes(c: readonly number[], a: readonly number[], b: readonly number[], panel: PanelSize, inset = 0.02): Fov {
  const span = 1 - 2 * inset;
  const tl = c.map((v, i) => v - (v - (a[i] ?? v)) / span);
  const br = c.map((v, i) => v + ((b[i] ?? v) - v) / span);
  return { tl, br, c: c.slice(), w: panel.width, h: panel.height };
}

/** The FOV's extent along one axis index, low to high. */
export function fovRange(fov: Fov, axis: number): [number, number] {
  const a = fov.tl[axis] ?? 0;
  const b = fov.br[axis] ?? 0;
  return a <= b ? [a, b] : [b, a];
}

/** A range grown by a fraction of its length on each side (runs cover the view plus a margin: the panel can change size). */
export function padRange([a, b]: readonly [number, number], margin = 0.15): [number, number] {
  const m = margin * (b - a);
  return [a - m, b + m];
}
