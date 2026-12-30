// Comparing images of a stack (issue #280): which belong together, alignments, and where each view looks.
import { describe as group, expect, it } from 'vitest';
import type { PlaneAlign, VolumeInfo } from '@allineate/core';
import {
  apply,
  compose,
  fitEitherWay,
  fitPoints,
  invert,
  laidTogether,
  lay,
  letGo,
  matrixOf,
  mirrored,
  laidAs,
  partsOf,
  poseOf,
  readAlign,
  rescaled,
  stackImages,
  turned,
  withAligns,
  type ImageSize,
  type XY,
} from '../src/compare/align.js';
import { MAX_PAIRS, movedPoint, nextPoint, NO_POINTS, pairsOf, placed, withoutPair, type Match } from '../src/compare/match.js';
import { outlineOf, roughFit } from '../src/compare/rough.js';
import { cameraFor, placeOf, readArrangement, scaleBar, toView } from '../src/compare/arrangement.js';
import { nextStain, pickViews, relation, sectionsOf, stainsAhead, tellApart } from '../src/compare/together.js';

const near = (a: readonly number[], b: readonly number[], tol = 1e-6) => a.forEach((v, i) => expect(Math.abs(v - b[i]!)).toBeLessThan(tol));

group('images that belong together', () => {
  const l = [
    { section: '1', contrast: 'DF' },
    { section: '1', contrast: 'BF' },
    { section: '2', contrast: 'DF' },
    { section: '1', contrast: 'NS' },
    {},
    { section: '9' },
  ];
  it('groups by section, and never groups images whose section is not known', () => {
    expect(sectionsOf(l)).toEqual([
      { section: '1', images: [0, 1, 3] },
      { section: '2', images: [2] },
      { section: null, images: [4] },
      { section: '9', images: [5] },
    ]);
  });
  it('steps round the stains of one section', () => {
    expect([nextStain(l, 0), nextStain(l, 1), nextStain(l, 3), nextStain(l, 0, -1), nextStain(l, 4)]).toEqual([1, 3, 0, 3, 4]);
    expect(stainsAhead(l, 1)).toEqual([3, 0]);
    expect(stainsAhead(l, 4)).toEqual([]);
  });
  it('says how two images relate', () => {
    expect([relation(l, 0, 3), relation(l, 0, 2), relation(l, 0, 5), relation(l, 0, 4)]).toEqual(['same', 'next', 'other', 'unknown']);
    const words = [{ section: 'a' }, { section: 'b' }, { section: 'c' }];
    expect([relation(words, 0, 1), relation(words, 0, 2)]).toEqual(['next', 'other']);
  });
  it('never takes two subjects, or numbers read in two folders, for one section', () => {
    const s = (subject: string, folder: string, from = 'stated') => ({ section: '1', subject, folder, from });
    const two = [s('01', 'a/'), s('02', 'b/'), s('01', 'c/')];
    expect(sectionsOf(two).map((g) => g.images)).toEqual([[0, 2], [1]]);
    expect([relation(two, 0, 1), relation(two, 0, 2), nextStain(two, 0), nextStain(two, 1)]).toEqual(['subject', 'same', 2, 1]);
    const guessed = [
      { section: '1', folder: 'a/', from: 'assumed' },
      { section: '1', folder: 'b/', from: 'assumed' },
      { section: '2', folder: 'b/', from: 'assumed' },
      { section: '1', folder: 'a/', from: 'stated' },
    ];
    expect([relation(guessed, 0, 1), relation(guessed, 0, 2), relation(guessed, 1, 2), relation(guessed, 0, 3)]).toEqual([
      'unknown',
      'unknown',
      'next',
      'same',
    ]);
    // one that somebody said counts in any folder
    expect(
      relation(
        [0, 1].map((i) => ({ section: '1', folder: `${i}/`, from: 'stated' })),
        0,
        1,
      ),
    ).toBe('same');
  });
  it('tells two images of one stain apart by their names', () => {
    const n = ['s1_acq-2x_Nissl.tif', 's1_acq-20x_Nissl.tif'];
    expect(n.map((x) => tellApart(x, n))).toEqual(['acq-2x', 'acq-20x']);
    expect(tellApart('a.tif', ['a.tif', 'a.tif'])).toBe('');
  });
  it('fills views with the stains of the section first', () => {
    expect(pickViews(l, [1], 3)).toEqual([1, 3, 0]);
    expect(pickViews(l, [2], 2)).toEqual([2, 3]);
    expect(pickViews(l, [0, 2], 4)).toEqual([0, 2, 1, 3]);
  });
});

const A: ImageSize = { w: 400, h: 300, um: [2, 2] };
const B: ImageSize = { w: 1000, h: 500, um: [0.5, 0.5] };
const laid = (q: { turn?: number; mirror?: boolean; scale?: number; x: number; y: number }) => ({ m: matrixOf(q), x: q.x, y: q.y });
const T = { turn: 37, mirror: true, x: -20, y: 55 };
/** turned, and stretched in one direction: what a turn and one size cannot hold */
const STRETCHED = { m: [0.95, 0.2, -0.1, 1.1] as const, x: 30, y: -40 };
const PTS: XY[] = [
  [10, 20],
  [390, 40],
  [200, 280],
];
group('alignment', () => {
  it('without one, images lie middle on middle, by size', () => {
    near(apply(poseOf(A), [200, 150]), [0, 0]);
    near(apply(poseOf(A), [300, 150]), apply(poseOf(B), [900, 250]));
  });
  it('a pose and its parts are the same thing', () => {
    const p = poseOf(B, laid({ ...T, scale: 1.1 }));
    const [l, q] = [laidAs(p, B), partsOf(laidAs(p, B).m)];
    near([q.turn, l.x, l.y, q.scale], [37, -20, 55, 1.1], 1e-5);
    expect(q.mirror).toBe(true);
    near(Object.values(compose(p, invert(p))), [1, 0, 0, 1, 0, 0]);
    expect(laidAs(poseOf(A), A)).toEqual({ m: [1, 0, 0, 1], x: 0, y: 0 });
    expect(partsOf()).toEqual({ turn: 0, mirror: false, scale: 1 });
  });
  it('a stretch in one direction is kept, also when the image is laid on, turned, and moved with another one', () => {
    expect(laidAs(poseOf(B, STRETCHED), B)).toEqual(STRETCHED);
    const al = lay([A, B, A], [], 1, 0, poseOf(B, STRETCHED));
    expect(al[1]).toMatchObject(STRETCHED);
    const on = lay([A, B, A], al, 0, 2, poseOf(A, laid({ turn: 90, x: 5, y: 6 })));
    near([...on[1]!.m, on[1]!.x, on[1]!.y], [-0.2, 0.95, -1.1, -0.1, 45, 36]);
  });
  it('turns clockwise on screen, and mirrors, about the point given', () => {
    const c: XY = [30, -10];
    const right = turned(poseOf(A), 90, c);
    near(apply(right, apply(invert(poseOf(A)), [40, -10])), [30, 0]); // what lay right of the point lies below it now
    near(apply(mirrored(poseOf(A), c), apply(invert(poseOf(A)), [40, 7])), [20, 7]);
  });
  it('finds turn and move from points, and keeps the size unless asked', () => {
    const p = poseOf(B, laid({ turn: 100, x: 5, y: -9 }));
    const f = fitPoints(
      B,
      PTS,
      PTS.map((q) => apply(p, q)),
      { mirror: false },
    )!;
    near(Object.values(f.pose), Object.values(p));
    expect(f.worst).toBeLessThan(1e-9);
    const big = poseOf(B, laid({ turn: 100, x: 5, y: -9, scale: 1.2 }));
    const to = PTS.map((q) => apply(big, q));
    expect(partsOf(laidAs(fitPoints(B, PTS, to, { mirror: false })!.pose, B).m).scale).toBeCloseTo(1, 8);
    expect(fitPoints(B, PTS, to, { mirror: false, scale: true })!.scale).toBeCloseTo(1.2, 9);
    expect(fitPoints(B, PTS.slice(0, 1), to, { mirror: false })).toBeNull();
    expect(fitPoints(B, [PTS[0]!, PTS[0]!], to, { mirror: false })).toBeNull();
  });
  it('three points tell a mirrored image, two do not', () => {
    const p = poseOf(A, laid(T));
    const to = PTS.map((q) => apply(p, q));
    expect(fitEitherWay(A, PTS, to, { mirror: false })!.mirror).toBe(true);
    expect(fitEitherWay(A, PTS.slice(0, 2), to, { mirror: false })!.mirror).toBe(false);
  });
  it('images laid on an image come along when that one is laid on another', () => {
    const images = [A, B, A, B];
    let al = lay(images, [undefined, undefined, undefined, undefined], 1, 0, poseOf(B, laid({ turn: 10, x: 3, y: 4 })));
    expect(laidTogether(al, 0, 1)).toBe(true);
    expect(laidTogether(al, 0, 2)).toBe(false);
    const between = () => Object.values(compose(invert(poseOf(images[0]!, al[0])), poseOf(images[1]!, al[1])));
    const was = between();
    al = lay(images, al, 0, 2, poseOf(A, laid({ turn: -50, x: 100, y: 0 })));
    expect([0, 1, 2].every((i) => laidTogether(al, i, 2))).toBe(true);
    near(between(), was, 1e-5);
    // together already: a correction moves that image alone
    const keep = al[1];
    al = lay(images, al, 0, 2, poseOf(A, laid({ turn: -51, x: 100, y: 0 })));
    expect(al[1]).toEqual(keep);
    al = letGo(al, 1);
    expect(al.map((x) => !!x)).toEqual([true, false, true, false]);
    expect(letGo(al, 0).some(Boolean)).toBe(false);
  });
});

const vol = (o: Partial<VolumeInfo>): VolumeInfo => ({ size: [2, 300, 400], voxel: [null, null, null], ...o }) as VolumeInfo;
group('sizes', () => {
  it('each image has its own pixel size, or that of the stack; one without counts as the others and says so', () => {
    expect(stackImages(vol({ planes: [{ pixel: 2, size: [100, 200] }, {}] }))).toEqual([
      { w: 200, h: 100, um: [2, 2], sized: true },
      { w: 400, h: 300, um: [2, 2], sized: false },
    ]);
    expect(stackImages(vol({ voxel: [null, 3, 3] }))[1]!.um).toEqual([3, 3]);
  });
  it('a corrected pixel size keeps each image at the same pixels of the other', () => {
    const al: PlaneAlign = { set: 1, ...laid({ turn: 20, x: 40, y: -10 }), how: 'hand' };
    const was = vol({ planes: [{ align: { ...al, m: [1, 0, 0, 1], x: 0, y: 0 } }, { align: al }] });
    const now = rescaled(was, { ...was, voxel: [null, 0.5, 0.5] });
    const across = (v: VolumeInfo) => {
      const s = stackImages(v);
      return apply(compose(invert(poseOf(s[0]!, v.planes![0]!.align)), poseOf(s[1]!, v.planes![1]!.align)), [12, 34]);
    };
    near(across(now), across(was));
  });
  it('one size for images that had their own removes the alignment', () => {
    const al: PlaneAlign = { set: 1, ...laid({ turn: 20, x: 40, y: -10 }), how: 'hand' };
    const was = vol({
      planes: [
        { pixel: 2, align: al },
        { pixel: 3, align: al },
      ],
    });
    const now = rescaled(was, { ...was, voxel: [null, 2, 2], planes: [{ align: al }, { align: al }] });
    expect(now.planes).toEqual([{}, {}]);
    expect(
      rescaled(was, {
        ...was,
        planes: [
          { pixel: 2, align: al, section: '4' },
          { pixel: 3, align: al },
        ],
      }).planes![0]!.align,
    ).toEqual(al);
  });
  it('planes that do not change stay the same objects', () => {
    const p = [{ section: '1' }, { section: '2' }];
    const q = withAligns(p, [undefined, { set: 1, m: [1, 0, 0, 1], x: 0, y: 0, how: 'hand' }]);
    expect(q[0]).toBe(p[0]);
    expect(withAligns(q, [])).toEqual(p);
  });
});

group('views', () => {
  it('where a view looks and back, turned, mirrored and stretched', () => {
    for (const al of [undefined, laid({ turn: 30, x: 5, y: 6 }), laid({ ...T, scale: 1.3 }), STRETCHED]) {
      const at = { x: 12, y: -7, um: 3 };
      const c = cameraFor(B, poseOf(B, al), al, at);
      const q = placeOf(B, poseOf(B, al), al, c);
      near([q.x, q.y, q.um], [12, -7, 3]);
      expect(Math.hypot(...c.turn)).toBeCloseTo(1, 12);
    }
  });
  it("Neuroglancer's turn puts a pixel where the common plane says", () => {
    const at = { x: 12, y: -7, um: 3 };
    const p = poseOf(A, laid(T));
    const c = cameraFor(A, p, laid(T), at);
    const [x, y, z, w] = c.turn;
    // the columns of the rotation: one step right and one down on screen, in pixels of the image
    const right = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w)].map((v) => v * c.zoom);
    const down = [2 * (x * y - z * w), 1 - 2 * (x * x + z * z)].map((v) => v * c.zoom);
    const pixel: XY = [c.x + 10 * right[0]! + 4 * down[0]!, c.y + 10 * right[1]! + 4 * down[1]!];
    near(apply(p, pixel), [at.x + 30, at.y + 12]);
  });
  it('what is drawn over a view lies on its image, also where the alignment stretches it and the view does not', () => {
    const at = { x: 12, y: -7, um: 3 };
    for (const al of [laid(T), STRETCHED]) {
      const c = cameraFor(B, poseOf(B, al), al, at);
      const [x, y, z, w] = c.turn;
      const right = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w)].map((v) => (v * c.zoom * Math.min(...B.um)) / B.um[0]);
      const down = [2 * (x * y - z * w), 1 - 2 * (x * x + z * z)].map((v) => (v * c.zoom * Math.min(...B.um)) / B.um[1]);
      const pixel: XY = [c.x + 10 * right[0]! + 4 * down[0]!, c.y + 10 * right[1]! + 4 * down[1]!];
      near(apply(compose(toView(al, at, [200, 100]), poseOf(B, al)), pixel), [210, 104]);
    }
    near(Object.values(toView(laid(T), at, [0, 0])), [1 / 3, 0, 0, 1 / 3, -4, 7 / 3]);
  });
  it('reads an arrangement, and nothing that is not one', () => {
    const a = { views: [{ plane: 1 }, { plane: 0, own: { x: 1, y: 2, um: 3 } }], active: 1, at: { x: 0, y: 0, um: 2 } };
    expect(readArrangement(JSON.parse(JSON.stringify(a)), 2)).toEqual(a);
    expect(readArrangement(a, 1)).toEqual({ views: [a.views[1]], active: 0, at: a.at });
    for (const x of [null, {}, { views: 'x' }, { views: [{ plane: -1 }, { plane: 0.5 }] }]) expect(readArrangement(x, 2)).toBeNull();
    expect(readArrangement({ views: [{ plane: 0, own: { x: 1, y: 2, um: 0 } }], at: { x: NaN } }, 1)).toEqual({
      views: [{ plane: 0 }],
      active: 0,
    });
    const al = { set: 1, m: [0.9, 0.2, -0.1, 1.1], x: 1, y: 2 };
    expect(readAlign({ ...al, extra: 1 })).toEqual({ ...al, how: 'hand' });
    expect(readAlign({ ...al, how: 'file' })).toEqual({ ...al, how: 'file' });
    // the form of links and projects before: 90 degrees clockwise after a mirror, at half the size
    const before = readAlign({ set: 1, turn: 90, mirror: true, scale: 0.5, x: 1, y: 2, how: 'outline' })!;
    expect(before).toMatchObject({ set: 1, x: 1, y: 2, how: 'outline' });
    near(before.m, [0, -0.5, -0.5, 0]);
    near(readAlign({ set: 1, turn: 0, x: 1, y: 2, how: 'hand' })!.m, [1, 0, 0, 1]);
    for (const x of [
      null,
      { set: 1 },
      { set: 1, turn: 'x', x: 1, y: 2 },
      { set: 1, turn: 5, scale: 0, x: 1, y: 2 },
      { ...al, set: 1.5 },
      { ...al, m: [1, 0, 0] },
      { ...al, m: [1, 0, 0, '1'] },
      { ...al, m: [1, 2, 1, 2] },
    ])
      expect(readAlign(x)).toBeUndefined();
  });
  it('a scale bar has a round length', () => {
    expect(scaleBar(2, 120)).toEqual({ px: 100, text: '200 µm' });
    expect(scaleBar(13, 120).text).toBe('1 mm');
    expect(scaleBar(0.004, 120).text).toBe('200 nm');
  });
});

group('matching points', () => {
  it('says which image comes next, and replaces a point whose partner is missing', () => {
    let m: Match = NO_POINTS;
    expect(nextPoint(m)).toEqual({ side: null, number: 1, full: false });
    m = placed(m, 'other', [1, 1]);
    expect(nextPoint(m)).toEqual({ side: 'own', number: 1, full: false });
    m = placed(m, 'other', [2, 2]);
    expect(m.other).toEqual([[2, 2]]);
    m = placed(m, 'own', [3, 3]);
    expect([pairsOf(m), nextPoint(m).side, nextPoint(m).number]).toEqual([1, null, 2]);
    m = movedPoint(m, 'own', 0, [4, 4]);
    expect(m).toEqual({ own: [[4, 4]], other: [[2, 2]] });
    expect(withoutPair(m, 0)).toEqual(NO_POINTS);
  });
  it('stops at a number of pairs', () => {
    let m: Match = NO_POINTS;
    for (let i = 0; i < MAX_PAIRS; i++) m = placed(placed(m, 'own', [i, 0]), 'other', [i, 1]);
    expect(nextPoint(m).full).toBe(true);
    expect(placed(m, 'own', [9, 9])).toBe(m);
  });
});

group('rough fit', () => {
  // an egg with a bite, dark on light or light on dark, seen from an image with its own size, turn and mirror
  const inside = (x: number, y: number) => (x / (y > 0 ? 90 : 110)) ** 2 + (y / 60) ** 2 < 1 && Math.hypot(x - 60, y + 45) > 28;
  const image = (um: number, al: Parameters<typeof laid>[0] | undefined, glass: number, tissue: number) => {
    const im: ImageSize = { w: Math.round(320 / um), h: Math.round(300 / um), um: [um, um] };
    const p = poseOf(im, al && laid(al));
    const data = new Uint8Array(im.w * im.h);
    for (let y = 0, i = 0; y < im.h; y++)
      for (let x = 0; x < im.w; x++, i++) {
        const [u, v] = apply(p, [x + 0.5, y + 0.5]);
        data[i] = (inside(u, v) ? tissue + (u > 0 ? 20 : 0) : glass) + ((x * 7 + y * 13) % 5);
      }
    return { im, outline: outlineOf(data, im.w, im.h, 1, um)! };
  };
  it('finds turn, mirror and place from the outline, across contrasts and sizes', () => {
    const ref = image(1, undefined, 10, 120);
    for (const al of [
      { turn: 140, x: 12, y: -8 },
      { turn: -65, x: -20, y: 5, mirror: true },
    ]) {
      const other = image(1.6, al, 230, 150);
      const f = roughFit(other.outline, ref.outline)!;
      expect(f.mirror).toBe(!!al.mirror);
      const [a, b] = [poseOf(other.im, laid(f)), poseOf(other.im, laid(al))];
      for (const q of [
        [20, 20],
        [180, 20],
        [100, 170],
      ] as XY[]) {
        const [u, v] = [apply(a, q), apply(b, q)];
        expect(Math.hypot(u[0] - v[0], u[1] - v[1])).toBeLessThan(8);
      }
    }
  });
  it('says no when the outlines differ, or there is none', () => {
    const ref = image(1, undefined, 10, 120);
    const bar = new Uint8Array(200 * 200);
    for (let y = 95; y < 105; y++) bar.fill(200, y * 200 + 20, y * 200 + 180);
    expect(roughFit(outlineOf(bar, 200, 200, 1, 1)!, ref.outline)).toBeNull();
    expect(outlineOf(new Uint8Array(10000), 100, 100, 1, 1)).toBeNull();
  });
});
