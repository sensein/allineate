import { describe, expect, it } from 'vitest';
import { fitByHand, readHand, type FitKind, type HandAlign, type HandFit, type Place3 } from '../src/align3d.js';
import { applied, type Affine } from '../src/together.js';

const A = { size: [400, 500, 600], voxel: [10, 10, 10] } as const;
const B = { size: [80, 200, 300], voxel: [25, 5, 5] } as const;
const SLIDE = { size: [1, 2000, 3000], voxel: [null, 0.5, 0.5] } as const;
type V = Parameters<typeof fitByHand>[1];
const [a, b, slide] = [A, B, SLIDE] as unknown as [V, V, V];

/** a matrix from voxels of `v` to voxels of A: turned about three axes, stretched, moved (um) */
function made(v: { voxel: readonly (number | null)[] }, turn: number[], stretch: number, move: number[], shear = 0): Affine {
  const rot = (k: number, t: number) => {
    const [i, j] = [(k + 1) % 3, (k + 2) % 3];
    const m = [0, 1, 2].map((r) => [0, 1, 2].map((c) => +(r === c)));
    m[i]![i] = m[j]![j] = Math.cos(t);
    m[i]![j] = -Math.sin(t);
    m[j]![i] = Math.sin(t);
    return m;
  };
  const mul = (p: number[][], q: number[][]) => p.map((r) => [0, 1, 2].map((c) => r.reduce((s, x, k) => s + x * q[k]![c]!, 0)));
  const m = mul(mul(mul(rot(0, turn[0]!), rot(1, turn[1]!)), rot(2, turn[2]!)), [
    [1, 0, 0],
    [shear, 1, 0],
    [0, 0, 1],
  ]);
  return m.map((r, i) => [...r.map((x, j) => (x * stretch * (v.voxel[j] ?? 10)) / 10), move[i]! / 10]);
}
const pairs = (m: Affine, at: Place3[], noise: (k: number) => number = () => 0): HandAlign['points'] =>
  at.map((p, k) => [p, applied(m, p).map((v, i) => v + noise(3 * k + i)) as unknown as Place3]);
const fit = (kind: FitKind, points: HandAlign['points'], v = b, more: Partial<HandAlign> = {}) =>
  fitByHand({ kind, points, ...more }, v, a);
const ok = (f: HandFit | string): HandFit => {
  if (typeof f === 'string') throw new Error(f);
  return f;
};
const near = (m: Affine, n: Affine, digits = 8) => m.forEach((r, i) => r.forEach((x, j) => expect(x).toBeCloseTo(n[i]![j]!, digits)));
const CORNERS: Place3[] = [
  [0, 0, 0],
  [80, 10, 20],
  [5, 200, 30],
  [10, 20, 300],
  [60, 150, 280],
];

describe('images of which one does not give the size of its pixels', () => {
  const uneven = { size: [100, 1000, 1000], voxel: [20, 2, 2] } as unknown as V;
  const loose = (size: number[]) => ({ size, voxel: [null, null, null] }) as unknown as V;
  // a slide with pixels of 0.5 um, tilted in a volume whose voxels are ten times as long along z
  const tilt = (p: Place3): Place3 => {
    const [y, x] = [p[1] * 0.5, p[2] * 0.5];
    return [(600 + y * Math.sin(0.6)) / 20, (300 + y * Math.cos(0.6)) / 2, (400 + x) / 2];
  };
  const on: Place3[] = [
    [0.5, 0, 0],
    [0.5, 900, 50],
    [0.5, 100, 1000],
    [0.5, 800, 900],
  ];
  it('a slide in a volume with uneven voxels', () => {
    const f = ok(fitByHand({ kind: 'similar', points: on.map((p) => [p, tilt(p)] as const) }, loose([1, 1000, 1200]), uneven));
    expect(f.um).toBe(true);
    expect(f.rms).toBeLessThan(1e-6);
    applied(f.matrix, [0.5, 333, 444]).forEach((v, k) => expect(v).toBeCloseTo(tilt([0.5, 333, 444])[k]!, 6));
  });
  it('a volume with uneven voxels on an image without sizes', () => {
    // the first image has cubes of 4 um, but does not say so
    const at = (p: Place3): Place3 => [(p[1] * 2) / 4 + 7, (-p[0] * 20) / 4 + 90, (p[2] * 2) / 4 + 3];
    const l: Place3[] = [
      [0, 0, 0],
      [10, 5, 90],
      [3, 80, 20],
      [15, 60, 70],
      [7, 30, 10],
    ];
    const f = ok(fitByHand({ kind: 'similar', points: l.map((p) => [p, at(p)] as const) }, uneven, loose([100, 100, 100])));
    expect(f.um).toBe(false);
    expect(f.rms).toBeLessThan(1e-6);
    applied(f.matrix, [2, 44, 33]).forEach((v, k) => expect(v).toBeCloseTo(at([2, 44, 33])[k]!, 6));
  });
});

describe('images aligned by hand', () => {
  it('finds the turn and the move of a volume from three places, also a large turn', () => {
    for (const turn of [
      [0, 0, 0],
      [0.3, -0.7, 1.1],
      [Math.PI, 0, 0],
      [0, Math.PI / 2, 0],
      [3, 3, 3],
    ]) {
      const m = made(B, turn, 1, [300, -200, 900]);
      const f = ok(fit('rigid', pairs(m, CORNERS.slice(0, 3))));
      near(f.matrix, m);
      expect(f.rms).toBeLessThan(1e-6);
      expect(f.spare).toBe(0);
      f.stretch.forEach((s) => expect(s).toBeCloseTo(1, 9));
    }
  });
  it('a stretch is found when asked, and shows as an error when not', () => {
    const m = made(B, [0.2, 0.1, -0.4], 1.1, [0, 50, 0]);
    near(ok(fit('similar', pairs(m, CORNERS))).matrix, m);
    const f = ok(fit('rigid', pairs(m, CORNERS)));
    expect(f.rms).toBeGreaterThan(20);
    expect(f.um).toBe(true);
    expect(f.mirrored).toBe(false);
  });
  it('shear needs four places that are not in one plane', () => {
    const m = made(B, [0.2, 0.1, -0.4], 1.1, [0, 50, 0], 0.3);
    near(ok(fit('affine', pairs(m, CORNERS))).matrix, m, 7);
    expect(fit('affine', pairs(m, CORNERS.slice(0, 3)))).toMatch(/1 more place: this fit needs 4/);
    const level = CORNERS.map(([, y, x]): Place3 => [7, y, x]);
    expect(fit('affine', pairs(m, level))).toMatch(/lie in one plane/);
  });
  it('lays a slide into a volume, turned and also turned over', () => {
    for (const turn of [
      [0.4, 0.8, -0.2],
      [0, Math.PI, 0.3],
    ]) {
      const m = made(SLIDE, turn, 1, [1000, 1500, 700]);
      const at: Place3[] = [
        [0.5, 100, 100],
        [0.5, 1900, 300],
        [0.5, 400, 2900],
        [0.5, 1500, 2000],
      ];
      near(ok(fit('rigid', pairs(m, at), slide)).matrix, m, 6);
      near(ok(fit('affine', pairs(m, at), slide)).matrix, m, 6);
      expect(ok(fit('affine', pairs(m, at.slice(0, 3)), slide)).spare).toBe(0);
    }
  });
  it('spreads the error of the person over the places, and gives it for each', () => {
    const m = made(B, [0.5, 0.2, 0.1], 1, [100, 100, 100]);
    const pts = pairs(m, CORNERS).map((p, k) => (k === 2 ? ([p[0], [p[1][0], p[1][1] + 10, p[1][2]]] as const) : p));
    const f = ok(fit('rigid', pts));
    expect(Math.max(...f.off)).toBe(f.off[2]);
    expect(f.off[2]).toBeGreaterThan(30);
    expect(f.off[2]).toBeLessThan(100);
    expect(f.rms).toBeCloseTo(Math.sqrt(f.off.reduce((s, v) => s + v * v, 0) / 5), 9);
  });
  it('tells a mirrored volume, and fits it when the person says so', () => {
    const m = made(B, [0.5, 0.2, 0.1], 1, [100, 100, 100]).map((r) => [r[0]!, r[1]!, -r[2]!, r[3]!]);
    expect(ok(fit('rigid', pairs(m, CORNERS))).mirrored).toBe(true);
    const f = ok(fit('rigid', pairs(m, CORNERS), b, { mirror: true }));
    near(f.matrix, m);
    expect(f.mirrored).toBe(false);
  });
  it('says what is wrong with places on one line, or all the same', () => {
    const m = made(B, [0, 0, 0], 1, [0, 0, 0]);
    const line = [0, 1, 2, 3].map((k): Place3 => [k * 10, k * 20, k * 30]);
    expect(fit('rigid', pairs(m, line))).toMatch(/on one line/);
    expect(fit('rigid', pairs(m, [line[1]!, line[1]!, line[1]!]))).toMatch(/are the same/);
    expect(fit('rigid', [])).toBe('Mark 3 more pairs of places: this fit needs 3.');
  });
  it('without a pixel size a pixel starts as large as one of the first image', () => {
    const none = { size: [80, 200, 300], voxel: [null, null, null] } as unknown as V;
    const m: Affine = [
      [2, 0, 0, 5],
      [0, 2, 0, 6],
      [0, 0, 2, 7],
    ];
    const f = ok(fit('similar', pairs(m, CORNERS), none));
    near(f.matrix, m);
    // the first image says how large its voxels are, so distances are um; and voxels when it does not
    expect(f.um).toBe(true);
    const g = ok(fitByHand({ kind: 'similar', points: pairs(m, CORNERS) }, none, none));
    near(g.matrix, m);
    expect(g.um).toBe(false);
  });
  it('reads what a link holds, and nothing else', () => {
    const h = { kind: 'rigid', points: pairs(made(B, [0, 0, 0], 1, [0, 0, 0]), CORNERS) };
    expect(readHand(JSON.parse(JSON.stringify(h)))).toEqual(h);
    for (const bad of [
      null,
      {},
      { ...h, kind: 'warp' },
      { ...h, points: h.points.slice(0, 2) },
      {
        ...h,
        points: [
          ...h.points,
          [
            [0, 0],
            [1, 1, 1],
          ],
        ],
      },
      {
        ...h,
        points: [
          ...h.points,
          [
            [0, 0, 1e9],
            [1, 1, 1],
          ],
        ],
      },
      { ...h, points: Array(101).fill(h.points[0]) },
    ])
      expect(readHand(bad)).toBeUndefined();
  });
});
