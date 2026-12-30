import type { VolumeInfo } from '@allineate/core';
import { expect, it } from 'vitest';
import { galleryScene, seriesOf, pageOf, gridLayout } from '../src/compare/gallery.js';
import type { SlabPlaces } from '../src/compare/slab-mri.js';
const row = (order: number, series = 'FS', key = 'DF') => ({ order, series, stains: { [key]: { image: order + '.zarr' } } });
const data = { slabs: { d: row(4), a: row(1), b: row(2, 'Nissl'), c: row(3, 'FS', 'BF') } } as unknown as SlabPlaces;
it('keeps contrast and series, sorting by map order', () => {
  expect(seriesOf(data, 'raw/4.zarr').map((s) => s.sample)).toEqual(['a', 'd']);
  expect(seriesOf(data, 'raw/5.zarr')).toEqual([]);
});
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
      { sample: 's1', info: a },
      { sample: 's2', info: b },
    ],
    900,
    300,
    { white: 0.5 },
  );
  expect(state.layers.map((l) => l.name)).toEqual(['s1', 's2']);
  expect(state.layers[1]).toMatchObject({
    shaderControls: { white: 0.5 },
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
      { layers: ['s1'], position: { link: 'unlinked' } },
      { layers: ['s2'], crossSectionScale: { link: 'unlinked' } },
    ],
  });
});
