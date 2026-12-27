import { describe, expect, it } from 'vitest';
import { labelKey } from '../src/labels.js';
import { labelCode, type Numbered, ShapeNumbers } from '../src/numbers.js';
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
  it('is not given again when the drawing is undone, and a file and a view keep the highest one', () => {
    const n = new ShapeNumbers();
    const a = shape('a', cortex, n.next(cortex, []));
    expect(n.next(cortex, [a])).toBe(2); // undone
    expect(n.next(cortex, [a])).toBe(3);
    expect(n.given).toBe(true);
    const c = labelCode(cortex);
    expect(n.most([a, shape('w', white, 4)])).toEqual({ [c]: 3, [labelCode(white)]: 4 });
    expect(n.most([a, shape('w', white, 4)], true)).toEqual({ [c]: 3 }); // the shapes show the 4
    expect(n.most([shape('b', cortex, 3)], true)).toEqual({});
    const m = new ShapeNumbers();
    m.take(JSON.parse(JSON.stringify(n.most([a]))));
    expect(m.given).toBe(false);
    for (const x of [null, 'x', [9], { [c]: '9' }, { [c]: 1e9 }, { [c.toUpperCase() + '0']: 9 }, { [labelKey(cortex)]: 9 }]) m.take(x);
    expect(m.next(cortex, [])).toBe(4);
  });
  it('has a code of the label, never its text', () => {
    expect(labelCode(cortex)).toMatch(/^[0-9a-f]{8}$/);
    expect(labelCode(cortex)).not.toBe(labelCode(white));
    expect(labelCode({ ...white, source: 'text', text: 'Mine' })).toBe(labelCode({ ...white, source: 'text', text: 'mine' }));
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
    expect(n.next(cortex, [])).toBe(8); // the 7 was given above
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
