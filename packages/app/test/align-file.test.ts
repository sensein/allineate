import { describe, expect, it } from 'vitest';
import { applied, type BesideImage, type FileRef, type VolumeInfo } from '@allineate/core';
import { alignFile } from '../src/align-file.js';

const file = (name: string) => ({ name }) as FileRef;
const base = { format: 'x', dtype: 'uint8', channels: [], rgb: false, notes: [] };
const first = { ...base, name: 'first', size: [100, 200, 300], voxel: [2, 2, 2], files: [file('first.ome.zarr')] } as unknown as VolumeInfo;
type Doc = {
  ome: {
    version: string;
    coordinateSystems: { path: string; name: string; axes: { name: string; unit?: string }[] }[];
    coordinateTransformations: { affine: number[][]; input: unknown; output: unknown }[];
  };
  allineate: { points: unknown[]; off: { rms: number } };
};

describe('the file of an alignment by hand (issue #242)', () => {
  it('goes from the named system of one image to that of the other, in their own units', () => {
    // the image has voxels of 1 um and its first voxel center at 10 um on every axis; it is moved by 5 of its voxels = 2.5 of the first
    const pts = [
      [10, 10, 10],
      [10, 50, 10],
      [10, 10, 50],
      [40, 20, 30],
    ];
    const b = {
      ...base,
      name: 'block',
      size: [60, 60, 60],
      voxel: [1, 1, 1],
      file: file('block.ome.zarr'),
      how: 'hand',
      matrix: [
        [0.5, 0, 0, 2.5],
        [0, 0.5, 0, 2.5],
        [0, 0, 0.5, 2.5],
      ],
      system: {
        space: 'scanner',
        matrix: [
          [1, 0, 0, 9.5],
          [0, 1, 0, 9.5],
          [0, 0, 1, 9.5],
        ],
      },
      hand: { kind: 'rigid', points: pts.map((p) => [p, p.map((x) => x / 2 + 2.5)]) },
    } as unknown as BesideImage;
    const doc = alignFile({ ...first, beside: [b] }, 0) as unknown as Doc;
    expect(doc.ome.version).toBe('0.6');
    expect(doc.ome.coordinateSystems.map((s) => [s.path, s.name, s.axes.length])).toEqual([
      ['block', 'scanner', 3],
      ['first', 'voxels', 3],
    ]);
    const t = doc.ome.coordinateTransformations[0]!;
    expect([t.input, t.output]).toEqual([
      { path: 'block', name: 'scanner' },
      { path: 'first', name: 'voxels' },
    ]);
    // voxel index 0 of the block (its center, place 0.5) lies at 10 um; in the first image at place 2.75, 2 * 2.75 - 1 = 4.5 um
    for (const x of applied(t.affine, [10, 10, 10])) expect(x).toBeCloseTo(4.5, 6);
    for (const x of applied(t.affine, [11, 11, 11])) expect(x).toBeCloseTo(5.5, 6);
    expect(doc.allineate.points).toHaveLength(4);
    expect(doc.allineate.off.rms).toBeLessThan(1e-6);
  });
  it('is not made for an image that nobody aligned', () => {
    expect(alignFile({ ...first, beside: [{ ...base, name: 'b' } as unknown as BesideImage] }, 0)).toBeNull();
    expect(alignFile(first, 0)).toBeNull();
  });
});
