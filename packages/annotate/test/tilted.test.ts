import { describe, expect, it } from 'vitest';
import {
  onCut,
  placesOf,
  planeOfCut,
  readPlane,
  shapeFromMeta,
  shapeMeta,
  tiltedBox,
  verticesOf,
  type Cut,
  type Shape,
} from '../src/index.js';

// the MRI of a real slab, whose fit stretches it a little: um -> um of the slab, seen in voxels of 8 x 3.6 x 2.5 um
const FIT = [
  [0.36176679, -0.32228022, -0.90596207, 63581.805],
  [0.96783396, 0.16278688, 0.35934039, 26167.413],
  [-0.024944941, 1.007005, -0.36402659, 184184.9],
];
const cut = FIT.map((r, i) => r.map((v) => v / [8, 3.6, 2.5][i]!)) as unknown as Cut;
const see = (p: readonly number[]) => cut.map((r) => r[0] * p[0]! + r[1] * p[1]! + r[2] * p[2]! + r[3]);
const VOXEL: [number, number, number] = [120, 120, 120];

describe('pictures cut at an angle (#461)', () => {
  const plane = planeOfCut(cut, 700.5);
  it('takes the plane on screen, with directions of length 1 at right angles', () => {
    expect(readPlane(JSON.parse(JSON.stringify(plane)))).toEqual(plane);
    see([...plane.point_um].reverse()).forEach((v, i) => expect(v).toBeCloseTo([0, 0, 700.5][i]!, 6));
  });
  it('gives the place in the view of each vertex, and back', () => {
    const at = onCut(cut, plane, VOXEL);
    const vs: [number, number][] = [
      [0, 0],
      [5000, 12000],
      [70000.5, 300],
    ];
    const places = placesOf(plane, vs);
    vs.forEach(([s, t], i) => {
      const [x, y, z] = see(places[i]!);
      expect(at.m[0][0] * (t + 0.5) + at.m[0][1] * (s + 0.5) + at.m[0][2]).toBeCloseTo(x!, 5);
      expect(at.m[1][0] * (t + 0.5) + at.m[1][1] * (s + 0.5) + at.m[1][2]).toBeCloseTo(y!, 5);
      expect(at.z([s, t])).toBeCloseTo(z!, 5);
      expect(z!).toBeCloseTo(700.5, 5);
    });
    verticesOf(plane, places).forEach((v, i) => v.forEach((n, k) => expect(n).toBeCloseTo(vs[i]![k]!, 5)));
    // half a layer of the MRI is 60 to 104 um: 24 to 42 planes of 2.5 um, a little more or less where the fit stretches it
    expect(at.half).toBeGreaterThan(24);
    expect(at.half).toBeLessThan(44);
  });
  it('counts the voxels of the box around a shape, and none outside the picture', () => {
    const flat = { point_um: [0, 0, 0], a: [0, 1, 0], b: [0, 0, 1] } as const;
    const vol = { shape: [10, 100, 100], voxel_size_um: [10, 10, 10], origin_um: [0, 0, 0] };
    const q = { point_um: [...flat.point_um], a: [...flat.a], b: [...flat.b] } as Parameters<typeof tiltedBox>[0];
    const ring = [
      [100, 100],
      [100, 200],
      [200, 200],
      [200, 100],
    ] as const;
    expect(tiltedBox(q, ring, vol)).toEqual({ box: 2 * 11 * 11, work: 3 * 11 * 11 });
    expect(tiltedBox({ ...q, point_um: [500, 0, 0] }, ring, vol)).toEqual({ box: 0, work: 0 });
  });
  it('takes only a plane that a label document takes', () => {
    for (const bad of [
      null,
      {},
      { axis: 'z' },
      { ...plane, a: [2, 0, 0] },
      { ...plane, b: plane.a },
      { ...plane, point_um: [0, NaN, 0] },
      { ...plane, a: ['1', 0, 0] },
    ])
      expect(readPlane(bad)).toBeNull();
  });
  it('goes along with the description of a shape', () => {
    const s = { id: 's', kind: 'polygon', closed: true, fill: true, axis: 'z', index: 0, cls: 1, mode: 'add', plane } as unknown as Shape;
    expect(readPlane(shapeMeta(s).plane)).toEqual(plane);
    expect(shapeMeta({ ...s, plane: undefined })).not.toHaveProperty('plane');
    expect(shapeFromMeta(shapeMeta(s), String).axis).toBe('z');
  });
});
