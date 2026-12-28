import { describe, expect, it } from 'vitest';
import { shapeLines, type ShapeAt } from '../src/modes/at-pointer.js';

const shape = (id: string, label = 'Cortex', cut = false): ShapeAt => ({ id, color: '#ff0000', label: { text: label }, cut });
const text = (all: ShapeAt[], room: number, names: Record<string, string> = {}) =>
  shapeLines(all, room, (id) => names[id]).map((l) => l.text);

describe('the shapes at the pointer', () => {
  it('has the name, and the label where the name does not say it', () => {
    expect(text([shape('a'), shape('b'), shape('c')], 4, { a: 'Cortex 2', b: 'odd fold', c: 'cortex' })).toEqual([
      'Cortex 2',
      'odd fold (Cortex)',
      'cortex',
    ]);
    expect(text([shape('a')], 4)).toEqual(['Cortex']);
  });
  it('writes a class of the list as the list does', () => {
    const of = { ...shape('a'), label: { text: 'white_matter', source: 'list' } };
    expect(shapeLines([of], 4, () => 'White matter 1')[0]!.text).toBe('White matter 1');
  });
  it('says what cuts out', () => expect(text([shape('a', 'Cortex', true)], 4, { a: 'Cortex 1' })).toEqual(['Cortex 1, cut out']));
  it('says on which image a dashed one was drawn', () =>
    expect(text([{ ...shape('a'), from: 'drawn on the photo, depth not known' }], 4)).toEqual([
      'Cortex, drawn on the photo, depth not known',
    ]));
  it('counts what has no room', () => {
    const all = ['a', 'b', 'c', 'd', 'e'].map((id) => shape(id));
    expect(text(all, 3)).toEqual(['Cortex', 'Cortex', 'Cortex', 'and 2 more']);
    expect(text(all, 5)).toHaveLength(5);
  });
  it('cuts long names of files', () => expect(text([shape('a', 'x'.repeat(5000))], 4)[0]!.length).toBeLessThan(80));
});
