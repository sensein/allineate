import { describe, expect, it } from 'vitest';
import {
  TraceStore,
  applyShapeOp,
  displayToViewport,
  globalToPlane,
  listLabel,
  nearestEdge,
  nearestVertex,
  pointInPolygon,
  polygonArea,
  shapeEdit,
  shapeCentre,
  shapeColor,
  shapeFromMeta,
  shapeGlobal,
  shapeMeta,
  simplifyClosed,
  viewportToDisplay,
  type Shape,
  type V2,
} from '../src/index.js';

// shape editing (issue #147)
const mk = (o: Partial<Shape> = {}): Shape => ({
  id: 'sedit',
  kind: 'polygon',
  closed: true,
  fill: true,
  mode: 'add',
  cls: 5,
  label: listLabel('regions', 5, 'cortex'),
  axis: 'z',
  index: 3,
  level: 0,
  vertices: [
    [0, 0],
    [0, 4],
    [4, 4],
    [4, 0],
  ],
  author: 'a1',
  created: '2026-12-20T12:00:00.000Z',
  ...o,
});

describe('screen <-> plane', () => {
  it('displayToViewport inverts viewportToDisplay for points on the panel, under rotation, zoom and translation', () => {
    const c = Math.cos(0.7);
    const s = Math.sin(0.7);
    const k = 2.5;
    // column-major: x column, y column, normal column, translation
    const inv = [k * c, k * s, 0, 0, -k * s, k * c, 0, 0, 0, 0, 1, 0, 10, -4, 7, 1];
    for (const [dx, dy] of [
      [0, 0],
      [13, -2],
      [-40.5, 77],
    ] as V2[]) {
      const d = viewportToDisplay(inv, dx, dy);
      const [x, y] = displayToViewport(inv, d);
      expect(x).toBeCloseTo(dx, 9);
      expect(y).toBeCloseTo(dy, 9);
    }
    // a point off the plane lands on its projection
    const [x, y] = displayToViewport(inv, [10, -4, 99]);
    expect([x, y]).toEqual([0, 0]);
  });
  it('shapeGlobal and globalToPlane round-trip a shape on its plane, whatever the dimension order', () => {
    const s = mk({ axis: 'y', vertices: [[1.5, 2.25]] });
    const dimIdx = { x: 0, y: 2, z: 1 };
    const g = shapeGlobal(s, [100, 200, 300, 9], dimIdx, [10, 20, 30], 2);
    expect(g[0]![2]).toBe(300); // the shape's own axis and other dimensions come from the position
    expect(g[0]![3]).toBe(9);
    expect(globalToPlane(g[0]!, 'y', dimIdx, [10, 20, 30], 2)).toEqual([1.5, 2.25]);
  });
});

describe('hit tests', () => {
  const sq: V2[] = [
    [0, 0],
    [0, 10],
    [10, 10],
    [10, 0],
  ];
  it('nearest vertex and nearest edge (a closed shape has the closing edge, an open one not)', () => {
    expect(nearestVertex(sq, [9, 1])).toEqual({ i: 3, d: Math.hypot(1, 1) });
    expect(nearestVertex([], [0, 0]).i).toBe(-1);
    const e = nearestEdge(sq, true, [5, -1]);
    expect(e.i).toBe(3);
    expect(e.at).toEqual([5, 0]);
    expect(e.d).toBe(1);
    expect(nearestEdge(sq, false, [5, -1]).i).toBe(0); // no closing edge: the nearest is 0 -> 1 (distance 5)
  });
  it('point in polygon and area', () => {
    expect(pointInPolygon(sq, [5, 5])).toBe(true);
    expect(pointInPolygon(sq, [11, 5])).toBe(false);
    expect(polygonArea(sq)).toBe(100);
  });
});

describe('simplify a closed outline', () => {
  it('drops points within the tolerance and keeps the corners', () => {
    const pts: V2[] = [];
    for (let i = 0; i < 10; i++) pts.push([0, i]);
    for (let i = 0; i < 10; i++) pts.push([i, 10 + (i % 2) * 0.1]);
    for (let i = 10; i > 0; i--) pts.push([10, i]);
    for (let i = 10; i > 0; i--) pts.push([i, 0]);
    const out = simplifyClosed(pts, 0.5);
    expect(out).toEqual([
      [0, 0],
      [0, 10],
      [10, 10],
      [10, 0],
    ]);
    expect(simplifyClosed(pts, 0)).toHaveLength(pts.length);
  });
  it('a nearly flat outline keeps three vertices', () => {
    const out = simplifyClosed(
      [
        [0, 0],
        [5, 0.01],
        [10, 0],
        [5, -0.01],
      ],
      1,
    );
    expect(out).toHaveLength(3);
  });
});

describe('shape operations', () => {
  const s = mk();
  it('move, insert and delete a vertex; translate', () => {
    expect(applyShapeOp(s, { op: 'move', i: 1, v: [0, 6] })).toMatchObject({
      vertices: [
        [0, 0],
        [0, 6],
        [4, 4],
        [4, 0],
      ],
    });
    expect(applyShapeOp(s, { op: 'insert', i: 4, v: [2, -1] })).toMatchObject({
      vertices: [
        [0, 0],
        [0, 4],
        [4, 4],
        [4, 0],
        [2, -1],
      ],
    });
    expect(applyShapeOp(s, { op: 'delete', i: 0 })).toMatchObject({
      vertices: [
        [0, 4],
        [4, 4],
        [4, 0],
      ],
      closed: true,
      fill: true,
    });
    expect(applyShapeOp(s, { op: 'translate', d: [1, -1] })).toMatchObject({
      vertices: [
        [1, -1],
        [1, 3],
        [5, 3],
        [5, -1],
      ],
    });
  });
  it('refuses what would break the shape', () => {
    const tri = mk({ vertices: s.vertices.slice(0, 3) });
    expect(applyShapeOp(tri, { op: 'delete', i: 0 })).toHaveProperty('error');
    expect(applyShapeOp(s, { op: 'move', i: 9, v: [0, 0] })).toHaveProperty('error');
    expect(applyShapeOp(s, { op: 'move', i: 0, v: [NaN, 0] })).toHaveProperty('error');
    expect(applyShapeOp(s, { op: 'insert', i: 6, v: [0, 0] })).toHaveProperty('error');
    expect(applyShapeOp(s, { op: 'simplify', tol: 0 })).toHaveProperty('error');
    expect(applyShapeOp(s, { op: 'close', fill: true })).toHaveProperty('error');
    expect(
      applyShapeOp(
        mk({
          kind: 'line',
          closed: false,
          fill: false,
          vertices: [
            [0, 0],
            [1, 1],
          ],
        }),
        { op: 'close', fill: true },
      ),
    ).toHaveProperty('error');
  });
  it('open and close', () => {
    expect(applyShapeOp(s, { op: 'open' })).toEqual({ kind: 'line', closed: false, fill: false, vertices: s.vertices });
    const line = mk({ kind: 'line', closed: false, fill: false });
    expect(applyShapeOp(line, { op: 'close', fill: true })).toEqual({ kind: 'polygon', closed: true, fill: true, vertices: s.vertices });
    expect(applyShapeOp(line, { op: 'open' })).toHaveProperty('error');
    expect(applyShapeOp(line, { op: 'fill', fill: true })).toHaveProperty('error');
    const outline = applyShapeOp(s, { op: 'fill', fill: false }) as typeof s;
    expect(outline).toEqual({ kind: s.kind, closed: true, fill: false, vertices: s.vertices });
    expect(applyShapeOp(outline, { op: 'fill', fill: true })).toHaveProperty('fill', true);
  });
});

describe('store: replace and remove are one undo step each, in place', () => {
  it('keeps the drawing order and undoes each step', () => {
    const st = new TraceStore();
    const a = shapeEdit(st.newId(), 'regions', mk({ id: 'sa' }), null);
    const b = shapeEdit(st.newId(), 'regions', mk({ id: 'sb' }), null);
    st.add(a);
    st.add(b);
    const a2 = shapeEdit(
      st.newId(),
      'regions',
      mk({
        id: 'sa',
        vertices: [
          [1, 1],
          [1, 2],
          [2, 2],
        ],
      }),
      null,
    );
    expect(st.replace(a.id, a2)).toBe(true);
    expect(st.shapes.map((x) => x.id)).toEqual(['sa', 'sb']);
    expect(st.shapeEdit('sa')!.shape!.vertices).toHaveLength(3);
    expect(st.remove(b.id)).toBe(true);
    expect(st.shapes.map((x) => x.id)).toEqual(['sa']);
    expect(st.replace(999, a2)).toBe(false);
    expect(st.remove(999)).toBe(false);
    st.undo();
    expect(st.shapes.map((x) => x.id)).toEqual(['sa', 'sb']);
    st.undo();
    expect(st.shapeEdit('sa')!.shape!.vertices).toHaveLength(4);
    st.redo();
    st.redo();
    expect(st.shapes.map((x) => x.id)).toEqual(['sa']);
  });
});

describe('regions list helpers (issue #149)', () => {
  it('shapeCentre: the plane centre along the axis and the middle of the bounding box in the plane', () => {
    // level 1 (f = 2), offsets z 10, y 20, x 30: voxel i of the level covers [off + 2 i, off + 2 i + 2)
    const c = shapeCentre(
      {
        axis: 'y',
        index: 4,
        vertices: [
          [0, 0],
          [2, 6],
          [1, 2],
        ],
      },
      [10, 20, 30],
      2,
    );
    expect(c).toEqual({ y: 20 + 9, z: 10 + 3, x: 30 + 7 });
  });
  it('shapeColor keeps #rrggbb only, lower case', () => {
    expect(shapeColor('#FFaa00')).toBe('#ffaa00');
    expect([shapeColor('red'), shapeColor('#fff'), shapeColor(3), shapeColor('#ffaa00;x')]).toEqual([null, null, null, null]);
  });
  it('a name travels in a link description, as one line of text', () => {
    const s = mk({ name: 'My shape' });
    expect(shapeFromMeta(shapeMeta(s), () => '').name).toBe('My shape');
    expect(shapeFromMeta({ ...shapeMeta(s), name: ' a\n\u0007b ' }, () => '').name).toBe('a b');
    for (const name of [7, '', ' \n ', null]) expect(shapeFromMeta({ ...shapeMeta(s), name }, () => '')).not.toHaveProperty('name');
    expect(shapeMeta(mk())).not.toHaveProperty('name');
  });
  it('a color travels in a link description', () => {
    const s = mk({ color: '#12ab34' });
    expect(shapeMeta(s).color).toBe('#12ab34');
    expect(shapeFromMeta(shapeMeta(s), () => '').color).toBe('#12ab34');
    expect(shapeFromMeta({ ...shapeMeta(s), color: 'javascript:1' }, () => '')).not.toHaveProperty('color');
    expect(shapeMeta(mk())).not.toHaveProperty('color');
  });
});
