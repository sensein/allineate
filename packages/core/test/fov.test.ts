import { describe, expect, it } from 'vitest';
import { fovFromProbes, fovFromState, fovRange, ngState, ngStateVirtual, padRange, type ViewState } from '../src/index.js';

/** The pilot's probeFov (ng-hook.js before the move), state branch, as the reference. */
function pilotFov(j: ViewState, r: { width: number; height: number }) {
  const d = (j.dimensions || {}) as Record<string, [number, string]>;
  const keys = Object.keys(d);
  const s = j.crossSectionScale as number;
  const pos = j.position as number[];
  const ix = keys.indexOf('x');
  const iy = keys.indexOf('y');
  const ex = s * r.width;
  const ey = s * (d.x![0] / d.y![0]) * r.height;
  const tl = pos.slice();
  const br = pos.slice();
  tl[ix] = pos[ix]! - ex / 2;
  br[ix] = pos[ix]! + ex / 2;
  tl[iy] = pos[iy]! - ey / 2;
  br[iy] = pos[iy]! + ey / 2;
  return { tl, br, c: pos.slice(), w: r.width, h: r.height };
}

const sp = [2.5632620818012346, 3.625, 2.5632620818012346];
const panel = { width: 970, height: 744 };

describe('field of view from the state', () => {
  it('matches the pilot for zarr (t, z, y, x) and virtual (x, y, z) states, anisotropic voxels', () => {
    const zs = ngState(['id'], { sp, off: [180247, 26568, -237] }, { cx: 24818 * sp[2]!, cy: 1023 * sp[1]!, z: 1019, p: 3.1 });
    expect(fovFromState(zs, panel)).toEqual(pilotFov(zs, panel));
    const vs = ngStateVirtual(['a', 'b'], { sp }, { cx: 5000, cy: 4000, z: 30, p: 12 }, false, 'http://h/');
    const f = fovFromState(vs, panel)!;
    expect(f).toEqual(pilotFov(vs, panel));
    // x extent = zoom (voxels per pixel) x panel width; y is scaled by the voxel aspect ratio
    expect(f.br[0]! - f.tl[0]!).toBeCloseTo((12 / sp[2]!) * panel.width, 9);
    expect(f.br[1]! - f.tl[1]!).toBeCloseTo((12 / sp[2]!) * (sp[2]! / sp[1]!) * panel.height, 9);
    expect(f.c).toEqual(vs.position);
  });
  it('declines states it cannot read (the caller falls back to hover probing)', () => {
    const vs = ngStateVirtual(['a'], { sp }, { cx: 5000, cy: 4000, z: 30, p: 12 }, false, 'http://h/');
    expect(fovFromState({ ...vs, displayDimensions: ['x', 'z', 'y'] }, panel)).toBeNull();
    expect(fovFromState({ ...vs, crossSectionScale: 0 }, panel)).toBeNull();
    expect(fovFromState({ ...vs, position: [1, 2] }, panel)).toBeNull();
    expect(fovFromState({ ...vs, dimensions: { a: [1, 'm'], y: [1, 'm'], z: [1, 'm'] } }, panel)).toBeNull();
    expect(fovFromState({ ...vs, position: undefined }, panel)).toBeNull();
    expect(fovFromState({ ...vs, displayDimensions: undefined }, panel)).not.toBeNull();
  });
  it('extrapolates the hover probes to the panel corners like the pilot (0.02 inset)', () => {
    const c = [100, 200, 5];
    const a = [100 - 0.48 * 50, 200 - 0.48 * 30, 5];
    const b = [100 + 0.48 * 50, 200 + 0.48 * 30, 5];
    const f = fovFromProbes(c, a, b, panel);
    expect(f.tl[0]).toBeCloseTo(75, 9);
    expect(f.br[1]).toBeCloseTo(215, 9);
    expect(f.tl[2]).toBe(5);
  });
  it('ranges are low to high and padding grows both sides by 15%', () => {
    const f = { tl: [10, 50], br: [0, 70], c: [5, 60], w: 1, h: 1 };
    expect(fovRange(f, 0)).toEqual([0, 10]);
    expect(fovRange(f, 1)).toEqual([50, 70]);
    expect(padRange([0, 100])).toEqual([-15, 115]);
  });
});
