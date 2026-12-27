import { describe, expect, it } from 'vitest';
import { type Numbered, ShapeNumbers } from '../src/numbers.js';
import { edited } from '../src/history.js';
import { listLabel, shapeFromMeta, shapeMeta, shapeNumber, type Shape, type ShapeLabel } from '../src/trace.js';

const cortex = listLabel('regions', 5, 'Cortex');
const white = listLabel('regions', 6, 'White matter');
const shape = (id: string, label: ShapeLabel, number?: number, created?: string): Numbered => ({
  id,
  label,
  ...(number ? { number } : {}),
  ...(created ? { created } : {}),
});

describe('the number of a shape', () => {
  it('is the next one of its label', () => {
    const n = new ShapeNumbers();
    expect(n.next(cortex, [])).toBe(1);
    expect(n.next(cortex, [shape('a', cortex, 1), shape('b', white, 7), shape('c', cortex, 3)])).toBe(4);
  });
  it('is not given again when its shape went, also the highest one', () => {
    const n = new ShapeNumbers();
    n.gone(cortex, 3);
    expect(n.next(cortex, [shape('a', cortex, 1)])).toBe(4);
    expect(n.next(white, [])).toBe(1);
    n.clear();
    expect(n.next(cortex, [])).toBe(1);
  });
  it('comes back from the record of a shape that a file no longer has', () => {
    const { records } = edited(
      [],
      { shape: 'x', by: 'Ana', kind: 'shape.delete', of: { id: 'x' }, had: { label: cortex, number: 6 } },
      new Set(),
    );
    expect(records[0]).toMatchObject({ kind: 'shape.delete', of: 'x', number: 6, label: cortex });
    const n = new ShapeNumbers();
    n.read(JSON.parse(JSON.stringify(records)));
    expect(n.next(cortex, [])).toBe(7);
    // records without them, of another kind or of another program, and what is no list
    const r = { ...records[0]!, number: 90 };
    for (const v of [
      null,
      'x',
      {},
      [3, null, { ...r, label: 'Cortex' }, { ...r, kind: 'comment.add' }, { ...r, number: '90' }, { ...r, number: 1e9 }, { ...r, at: '' }],
    ])
      n.read(v);
    expect(n.next(cortex, [])).toBe(7);
  });
  it('is given once to the shapes of an older file, in the order of drawing', () => {
    const at = (s: number) => `2026-12-01T10:00:0${s}.000Z`;
    const list = [
      shape('c', cortex, undefined, at(3)),
      shape('w', white, undefined, at(2)),
      shape('a', cortex, undefined, at(1)),
      shape('0', cortex),
    ];
    new ShapeNumbers().fill(list);
    expect(Object.fromEntries(list.map((s) => [s.id, s.number]))).toEqual({ '0': 1, a: 2, c: 3, w: 1 });
  });
  it('stays with those that have one; the others come after all that were used', () => {
    const n = new ShapeNumbers();
    n.gone(cortex, 5);
    const list = [shape('a', cortex), shape('b', cortex, 2), shape('c', cortex, 2), shape('w', white)];
    n.fill(list, [shape('mine', white, 4)]);
    expect(list.map((s) => s.number)).toEqual([6, 2, 2, 5]); // two files can both have a Cortex 2
  });
  it('is in a link, and only a whole number from 1 counts', () => {
    const s = {
      id: 's1',
      kind: 'line',
      closed: false,
      fill: false,
      mode: 'add',
      cls: 5,
      label: cortex,
      axis: 'z',
      index: 1,
      level: 0,
      vertices: [],
      author: '',
      created: '',
      number: 4,
    } as Shape;
    const back = (m: Record<string, unknown>) => shapeFromMeta(m, () => 'Cortex').number;
    expect(back({ ...shapeMeta(s) })).toBe(4);
    for (const v of [0, -1, 1.5, '4', null, 1e9]) expect([back({ ...shapeMeta(s), number: v }), shapeNumber(v)]).toEqual([undefined, null]);
  });
});
