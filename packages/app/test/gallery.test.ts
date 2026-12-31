import type { VolumeInfo } from '@allineate/core';
import { expect, it } from 'vitest';
import { galleryScene, galleryControls, pageOf, gridLayout } from '../src/compare/gallery.js';
it('keeps the selected section when the count changes and never duplicates the tail', () => {
  expect(pageOf(21, 20, 9)).toEqual({ start: 18, end: 21 });
  expect(pageOf(21, 20, 4)).toEqual({ start: 20, end: 21 });
  expect(pageOf(21, 0, 25)).toEqual({ start: 0, end: 21 });
});
it('makes one viewer per image including the short last row', () => {
  expect(gridLayout([1, 2, 3], 2)).toEqual({ type: 'column', children: [{ type: 'row', children: [1, 2] }, 3] });
  expect(gridLayout([1], 1)).toBe(1);
});

it('centers unequal sections without moving the underlying files or sharing cameras', () => {
  const slide = (width: number) =>
    ({
      size: [1, 80, width],
      voxel: [null, 0.5, 0.5],
      channels: [{}, {}, {}],
      rgb: true,
      shape: 'image',
      zarr: [{ axes: ['c', 'y', 'x'], names: ['c', 'y', 'x'], shift: [0, 0.5, 0.5], url: 'https://example.org/' }],
    }) as unknown as VolumeInfo;
  const a = slide(100),
    b = slide(200);
  const { state } = galleryScene(
    [
      { sample: 'same', info: a },
      { sample: 'same', info: b },
    ],
    900,
    300,
  );
  expect(state.layers.map((l) => l.name)).toEqual(['image-1', 'image-2']);
  expect(state.layers[1]).toMatchObject({
    source: {
      transform: {
        matrix: [
          [1, 0, 0, 0, 0],
          [0, 1, 0, 0, -39.5],
          [0, 0, 1, 0, -99.5],
          [0, 0, 0, 1, 0],
        ],
      },
    },
  });
  expect(b.zarr![0]!.shift).toEqual([0, 0.5, 0.5]);
  expect(state.layout).toMatchObject({
    type: 'row',
    children: [
      { layers: ['image-1'], position: { link: 'unlinked' } },
      { layers: ['image-2'], crossSectionScale: { link: 'unlinked' } },
    ],
  });
});

it('measures each gray image independently and keeps a blank one unchanged', () => {
  const im = { channels: [{}], dtype: 'uint16' } as VolumeInfo;
  const ramp = Float32Array.from({ length: 10000 }, (_, i) => 50 + (i % 1000));
  const auto = (data: Float32Array) => galleryControls(im, {}, data, data.length);
  expect(auto(ramp)).toHaveProperty('value');
  expect(auto(ramp)).not.toEqual(auto(ramp.map((v) => v * 4)));
  expect(auto(new Float32Array(10000))).toEqual({});
});
