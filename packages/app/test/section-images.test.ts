import { describe, expect, it } from 'vitest';
import { imagesOf, neighborOf, onImage, sameTissue } from '../src/compare/section-images.js';
import type { Affine, SlabPlaces } from '../src/compare/slab-mri.js';

const from: Affine = [
  [1, 0.01, 0, 320],
  [-0.01, 0.998, 0, 380],
  [0, 0, 1, 0],
];
const places = {
  mri: {},
  slabs: {
    s1: { stains: { FS_DF: { image: 'a_DF.zarr', name: 'DF' }, FS_BF: { image: 'a_BF.zarr', name: 'BF', from_first_um: from } } },
    s2: { stains: { FS_DF: { image: 'b_DF.zarr' } } },
  },
} as unknown as SlabPlaces;

describe('the images of a section', () => {
  it('are there where a section has several', () => {
    const l = imagesOf(places, 'raw/a_BF.zarr')!;
    expect([l.sample, l.own.name, l.all.map((q) => q.name)]).toEqual(['s1', 'BF', ['DF', 'BF']]);
    expect(imagesOf(places, 'raw/b_DF.zarr')).toBeNull();
    expect(imagesOf(places, 'raw/c_DF.zarr')).toBeNull();
  });
  it('lie on each other by the matrices of the files, with half a voxel for the middle of the first one', () => {
    const [d, b] = imagesOf(places, 'raw/a_DF.zarr')!.all as [never, never];
    const [D, B] = [{ voxel: [null, 0.44, 0.44] }, { voxel: [null, 0.5, 0.5] }] as [never, never];
    const p = sameTissue(d, b, D, B, [1000.5, 2000.5, 0.5]);
    expect(p[0]).toBeCloseTo((440 + 8.8 + 320) / 0.5 + 0.5, 6);
    expect(p[1]).toBeCloseTo((-4.4 + 880 * 0.998 + 380) / 0.5 + 0.5, 6);
    const back = sameTissue(b, d, B, D, p);
    [1000.5, 2000.5, 0.5].forEach((v, i) => expect(back[i]).toBeCloseTo(v, 6));
    // the matrix for the viewer, z, y, x
    const m = onImage(d, b, D, B).map((r) => r[0] * 0.5 + r[1] * p[1]! + r[2] * p[0]! + r[3]);
    [0.5, 2000.5, 1000.5].forEach((v, i) => expect(m[i]).toBeCloseTo(v, 5));
  });
  it('have the neighbor in another stain beside them, by the way through the template', () => {
    const at = (dx: number): Affine => [
      [1, 0, 0, dx],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
    ];
    const piece = (order: number, series: string, dx: number, more = {}) => ({
      order,
      series,
      stains: { A: { image: `${series}${order}.zarr`, slab_from_mri_um: at(dx) } },
      ...more,
    });
    const p = (slabs: object) => ({ mri: {}, slabs }) as unknown as SlabPlaces;
    const n = neighborOf(p({ a: piece(1, 'Nissl', 50), b: piece(2, 'tracer', 20), c: piece(3, 'Nissl', 70) }), 'b')!;
    expect([n.sample, n.image.name, n.image.image, n.doubt]).toEqual(['a', 'Nissl', 'Nissl1.zarr', false]);
    expect(n.image.from).toEqual(at(30));
    // the one after it, where the one before is missing or of the same stain
    expect(neighborOf(p({ b: piece(2, 'tracer', 20), c: piece(3, 'Nissl', 70, { doubt: 'x' }) }), 'b')).toMatchObject({
      sample: 'c',
      doubt: true,
    });
    expect(neighborOf(p({ a: piece(1, 'tracer', 0), b: piece(2, 'tracer', 20) }), 'b')).toBeNull();
    expect(
      neighborOf(p({ a: { ...piece(1, 'Nissl', 0), stains: { A: { image: 'x', no: 'no place' } } }, b: piece(2, 'tracer', 20) }), 'b'),
    ).toBeNull();
  });
});
