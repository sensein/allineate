// demo/ng-state.js moved to packages/core/src/ng-state.ts: same states as the pilot module (golden recorded from it).
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fileNgState, NG_SHADER, ZARR_URL, ngState, ngStateVirtual, virtualUrl, volumeIdOf, xPerPixel } from '../src/index.js';

const golden = JSON.parse(fs.readFileSync(new URL('./golden/ng-state.json', import.meta.url), 'utf8'));
const sp = [2.5632620818012346, 3.625, 2.5632620818012346];
const view = { cx: 24818 * sp[2]!, cy: 1023 * sp[1]!, z: 1019, p: 3.1 };
const ids = ['0b4c1d8a-1111-4222-8333-944455556666', '1c5d2e9b-aaaa-4bbb-8ccc-dddeeeefff00'];

describe('ng-state (moved from the pilot)', () => {
  it('matches the pilot module output', () => {
    expect(NG_SHADER).toBe(golden.NG_SHADER);
    expect(ZARR_URL(ids[0]!)).toBe(golden.zarrUrl);
    expect(ngState([ids[0]!], { sp, off: [180247, 26568, -237] }, view)).toEqual(golden.strip);
    expect(ngState(ids, { sp, off: [1, 2, 3] }, view, { lo: 4.123, hi: 9.876, gamma: 1.234 })).toEqual(golden.slabNative);
    expect(ngStateVirtual(ids, { sp }, view, true, 'https://sensein.github.io/allineate/index.html')).toEqual(golden.slabVirtual);
    expect(virtualUrl(ids, false, 'http://localhost:8000/index.html')).toBe(golden.virtualUrl);
  });
  it('a stitched slab added to an open view carries its page token (issue #73); a new view goes without one', () => {
    const T = 'c'.repeat(32);
    expect(virtualUrl(ids, true, 'http://localhost:8000/index.html', T)).toBe(
      `http://localhost:8000/virtual/${T}/slab/${ids[0]}+${ids[1]}~s`,
    );
    expect(virtualUrl(ids, true, 'http://localhost:8000/index.html', null)).toBe(
      `http://localhost:8000/virtual/slab/${ids[0]}+${ids[1]}~s`,
    );
    expect(volumeIdOf(virtualUrl(ids, true, 'http://localhost:8000/index.html', T))).toEqual({
      which: 'slab',
      id: `${ids[0]}+${ids[1]}~s`,
      token: T,
    });
  });
});

describe('the zoom an opened image starts with', () => {
  const panel = { width: 1000, height: 1000 };
  const v = (voxel: [number | null, number | null, number | null], shape: 'volume' | 'plane' = 'volume') =>
    ({ name: 'x', size: [40, 2000, 2000], voxel, channels: [{ name: 'gray' }], rgb: false, shape, dtype: 'uint16' }) as Parameters<
      typeof fileNgState
    >[0];
  /** voxels of x per screen pixel, as Neuroglancer works it out from the state */
  const across = (q: Parameters<typeof fileNgState>[0]) => {
    const st = fileNgState(q, 'zarr://x', panel);
    return xPerPixel({ dimensions: st.dimensions, displayDimensions: st.displayDimensions, crossSectionScale: st.crossSectionScale });
  };
  it.each([
    ['cubes', v([2, 2, 2])],
    ['thin planes', v([0.5, 2, 2])],
    ['thick planes', v([50, 2, 2])],
    ['a known pixel size and an unknown distance between planes', v([null, 2, 2])],
    ['nothing known', v([null, null, null])],
    ['one plane', v([null, 0.25, 0.25], 'plane')],
    ['large pixels', v([null, 24, 24])],
  ])('the plane fills the panel: %s', (_, q) => {
    expect(across(q)).toBeCloseTo(2.1, 6);
  });
});
