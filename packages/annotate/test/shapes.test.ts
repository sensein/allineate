import { describe, expect, it } from 'vitest';
import {
  TraceStore,
  axisIndices,
  draftKey,
  isClosedKind,
  listLabel,
  minVertices,
  outlinePoints,
  pathToPlane,
  renderBox,
  roundVertices,
  shapeEdit,
  shapeFromMeta,
  sanitizeLabel,
  fallbackLabel,
  shapeId,
  shapeMeta,
  simplifyOpen,
  taskBounds,
  type Shape,
} from '../src/index.js';

// vector shapes bound to one plane (issue #145)
const mk = (o: Partial<Shape> = {}): Shape => ({
  id: 'sabc',
  kind: 'polygon',
  closed: true,
  fill: true,
  mode: 'add',
  cls: 5,
  label: listLabel('regions', 5, 'cortex'),
  axis: 'z',
  index: 3,
  level: 2,
  vertices: [
    [0, 0],
    [0, 3],
    [3, 3],
  ],
  author: 'a1',
  created: '2026-12-20T12:00:00.000Z',
  ...o,
});
const mask = (n: number) => new Uint8Array(n).fill(1);

describe('shape kinds', () => {
  it('lines are open and need 2 vertices; polygons and freehand regions are closed and need 3', () => {
    expect([isClosedKind('line'), isClosedKind('polygon'), isClosedKind('freehand')]).toEqual([false, true, true]);
    expect([minVertices('line'), minVertices('polygon'), minVertices('freehand')]).toEqual([2, 3, 3]);
  });
  it('makes stable-looking ids and list labels shaped for #148', () => {
    expect(shapeId(() => 0.5)).toBe('s' + 'i'.repeat(10));
    expect(shapeId()).toMatch(/^s[0-9a-z]{10}$/);
    expect(listLabel('layers', 9, 'layer_3')).toEqual({ source: 'list', list: 'layers', text: 'layer_3', class: 9 });
  });
});

describe('shape edits: the vector is the source of truth, the fill derived', () => {
  it('a closed shape with fill writes its class on its own plane only', () => {
    const e = shapeEdit(1, 'regions', mk({ axis: 'y', index: 4 }), { a0: 1, b0: 2, h: 2, w: 3, mask: mask(6) });
    expect(e.box).toEqual([1, 4, 2, 2, 1, 3]);
    expect(e.fill).toBe(5);
    const all = renderBox([e], 'regions', 0, 8, 0, 8, 0, 8);
    let n = 0;
    for (let z = 0; z < 8; z++)
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (all[(z * 8 + y) * 8 + x]) n += y === 4 ? 1 : 100;
    expect(n).toBe(6);
    expect(shapeEdit(2, 'regions', mk({ mode: 'subtract' }), { a0: 0, b0: 0, h: 1, w: 1, mask: mask(1) }).fill).toBe(0);
    expect(() => shapeEdit(3, 'regions', mk(), { a0: 0, b0: 0, h: 2, w: 2, mask: mask(3) })).toThrow(RangeError);
  });
  it('an open line, or a closed shape with fill off, writes no voxel', () => {
    const line = shapeEdit(1, 'regions', mk({ kind: 'line', closed: false, fill: false }), { a0: 0, b0: 0, h: 1, w: 1, mask: mask(1) });
    const nofill = shapeEdit(2, 'regions', mk({ fill: false }), null);
    for (const e of [line, nofill]) {
      expect(e.data.length).toBe(0);
      expect(e.box).toEqual([0, 0, 0, 0, 0, 0]);
      expect(e.shape).toBeDefined();
    }
    expect(taskBounds([line, nofill], 'regions')).toBeNull();
    expect(renderBox([line, nofill], 'regions', 0, 4, 0, 4, 0, 4).some((v) => v)).toBe(false);
  });
  it('undo and redo work per shape, filled or not', () => {
    const s = new TraceStore();
    s.add(shapeEdit(s.newId(), 'regions', mk({ id: 'a' }), { a0: 0, b0: 0, h: 1, w: 1, mask: mask(1) }));
    s.add(shapeEdit(s.newId(), 'regions', mk({ id: 'b', kind: 'line', closed: false, fill: false }), null));
    expect(s.shapes.map((q) => q.id)).toEqual(['a', 'b']);
    s.undo();
    expect(s.shapes.map((q) => q.id)).toEqual(['a']);
    expect(s.counts('regions')).toEqual({ 5: 1 });
    s.undo();
    expect(s.shapes).toEqual([]);
    expect(s.counts('regions')).toEqual({});
    s.redo();
    s.redo();
    expect(s.shapes.map((q) => q.id)).toEqual(['a', 'b']);
  });
});

describe('vertices', () => {
  it('rounds to the 0.1-voxel grid and drops repeats', () => {
    expect(
      roundVertices([
        [1.04, 2.06],
        [1.01, 2.09],
        [3.33, -0.04],
      ]),
    ).toEqual([
      [1, 2.1],
      [3.3, -0],
    ]);
  });
  it('simplifies an open path, keeping both ends', () => {
    const p: [number, number][] = [
      [0, 0],
      [1, 0.05],
      [2, -0.05],
      [3, 0],
      [3, 2],
    ];
    expect(simplifyOpen(p, 0.2)).toEqual([
      [0, 0],
      [3, 0],
      [3, 2],
    ]);
    expect(simplifyOpen(p, 0)).toEqual(p);
    expect(simplifyOpen(p.slice(0, 2), 5)).toEqual(p.slice(0, 2));
  });
  it('maps click-placed points on an x-z plane to the plane of the first point', () => {
    // global points (z, y, x order here) on a y plane; level 1 (f = 2), offset 0: y = 9 -> plane index 4
    const { index, vertices } = pathToPlane(
      [
        [1, 9, 1],
        [5, 9.4, 1],
        [5, 9, 7],
      ],
      'y',
      { z: 0, y: 1, x: 2 },
      [0, 0, 0],
      2,
    );
    expect(index).toBe(4);
    expect(vertices).toEqual([
      [0, 0],
      [2, 0],
      [2, 3],
    ]);
  });
});

describe('placing vertices by clicks: keys', () => {
  it('Enter finishes with enough vertices, Backspace removes the last, Esc cancels', () => {
    expect(draftKey('Enter', 'polygon', 3)).toBe('finish');
    expect(draftKey('Enter', 'polygon', 2)).toBe('short');
    expect(draftKey('Enter', 'line', 2)).toBe('finish');
    expect(draftKey('Backspace', 'line', 2)).toBe('pop');
    expect(draftKey('Backspace', 'polygon', 1)).toBe('cancel');
    expect(draftKey('Escape', 'line', 5)).toBe('cancel');
    expect(draftKey('a', 'line', 5)).toBeNull();
  });
});

describe('outlines in the view state and in shared links', () => {
  it('a shape description round-trips through shapeMeta / shapeFromMeta', () => {
    const s = mk({ kind: 'line', closed: false, fill: false, axis: 'x', index: 7, params: { simplify_vox: 0.5 } });
    const back = shapeFromMeta(JSON.parse(JSON.stringify({ trace: 1, task: 'regions', ...shapeMeta(s) })), () => '?');
    expect(back).toEqual({
      id: s.id,
      kind: 'line',
      closed: false,
      fill: false,
      mode: 'add',
      cls: 5,
      label: s.label,
      axis: 'x',
      index: 7,
      author: 'a1',
      created: s.created,
      params: { simplify_vox: 0.5 },
    });
  });
  it('an outline from an older link (task, cls, mode only) is a filled freehand region with a derived label and no plane data', () => {
    const back = shapeFromMeta({ trace: 1, doc: 'd', task: 'regions', cls: 6, mode: 'subtract' }, (c) => (c === 6 ? 'white_matter' : '?'));
    expect(back).toMatchObject({ id: '', kind: 'freehand', closed: true, fill: true, mode: 'subtract', axis: null, index: null });
    expect(back.label).toEqual({ source: 'list', list: 'regions', text: 'white_matter', class: 6 });
    expect(shapeFromMeta({ kind: 'blob', sid: 'bad id!', axis: 'w', index: 1.5 }, () => '').kind).toBe('freehand');
    expect(shapeFromMeta({ sid: 'bad id!' }, () => '').id).toBe('');
  });
  it('a label from a link is kept only as the label schema accepts it, else the derived label is used', () => {
    const name = (c: number) => (c === 5 ? 'cortex' : '?');
    const isClass = (c: number) => c === 5 || c === 6;
    const from = (label: unknown, task = 'regions') => shapeFromMeta({ trace: 1, task, cls: 5, label }, name, isClass).label;
    const derived = { source: 'list', list: 'regions', text: 'cortex', class: 5 };
    const onto = {
      source: 'ontology',
      text: 'cortex',
      term: 'UBERON:0001851',
      iri: 'http://purl.obolibrary.org/obo/UBERON_0001851',
      ontology: 'uberon',
      class: 5,
    };
    expect(from(onto)).toEqual(onto);
    expect(from({ ...onto, extra: { x: 1 } })).toEqual(onto); // unknown keys are dropped
    for (const bad of [
      { source: 'guess', text: 'cortex' }, // unknown source
      { source: 'text', text: '' }, // empty text
      { source: 'text', text: 'x'.repeat(257) }, // too long
      { source: 'list', text: 'cortex' }, // a list label without its list
      { source: 'ontology', text: 'cortex' }, // an ontology label without its term
      { source: 'text', text: 'cortex', class: 'five' }, // class not an id
      { source: 'text', text: 'cortex', class: 9 }, // a class that does not exist
      { source: 'text', text: 'cortex', class: 0 }, // unlabeled
      { source: 'text', text: 'cortex', list: 3 }, // list not a string
      { source: 'ontology', text: 'c', term: 'T:1', iri: 'h'.repeat(2049) },
      { ...onto, ontology: undefined }, // 1.2.0: an ontology label names its ontology
      { ...onto, iri: undefined }, // ... and its IRI
      { ...onto, term: 'UBERON 0001851' }, // the term is a CURIE
      { ...onto, iri: 'javascript:alert(1)' }, // the IRI is http(s)
      { source: 'text', text: 'cortex', term: 'not a curie' },
      'cortex',
      ['cortex'],
      null,
    ])
      expect(from(bad), JSON.stringify(bad)).toEqual(derived);
    // without a label set the derived label is free text (a list label needs its list)
    expect(from(undefined, '')).toEqual({ source: 'text', text: 'cortex', class: 5 });
    expect(fallbackLabel('', 7, '')).toEqual({ source: 'text', text: '7', class: 7 });
    expect(sanitizeLabel({ source: 'text', text: 'a', class: 300 })).toBeNull();
    // author and created are capped
    const long = shapeFromMeta({ author: 'a'.repeat(1000), created: 'c'.repeat(100) }, name);
    expect([long.author.length, long.created.length]).toEqual([256, 64]);
  });
  it('places outline points by dimension name, in the layer order, closing closed shapes', () => {
    expect(axisIndices(['x', 'y', 'z'])).toEqual({ x: 0, y: 1, z: 2 });
    expect(axisIndices(['t', 'z', 'y', 'x'])).toEqual({ x: 3, y: 2, z: 1 });
    expect(axisIndices(['x', 'y'])).toBeNull();
    const s = {
      axis: 'y' as const,
      index: 2,
      closed: true,
      vertices: [
        [0, 0],
        [1, 0],
        [1, 1],
      ] as [number, number][],
    };
    // level 1 (f = 2), offset (z, y, x) = (10, 20, 30): a vertex [a, b] on y plane 2 is at z = 10 + (a + .5) 2, x = 30 + (b + .5) 2
    const xyz = outlinePoints(s, ['x', 'y', 'z'], [10, 20, 30], 2, () => 0);
    expect(xyz).toEqual([
      [31, 25, 11],
      [31, 25, 13],
      [33, 25, 13],
      [31, 25, 11],
    ]);
    const tzyx = outlinePoints({ ...s, closed: false }, ['t', 'z', 'y', 'x'], [10, 20, 30], 2, (k) => (k === 't' ? 9 : NaN));
    expect(tzyx).toEqual([
      [9, 11, 25, 31],
      [9, 13, 25, 31],
      [9, 13, 25, 33],
    ]);
  });
});
