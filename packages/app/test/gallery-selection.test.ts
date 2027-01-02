import { describe, expect, it } from 'vitest';
import { clampPage, inPolygon, pageCount, pageItems, Selection } from '../src/gallery/selection.js';

const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
const made = (mode: 'many' | 'one' | 'none' = 'many') => {
  const s = new Selection(mode);
  s.setItems(ids);
  return s;
};

describe('the choice of a gallery', () => {
  it('toggles, and gives the chosen in list order', () => {
    const s = made();
    s.toggle('d');
    s.toggle('b');
    s.toggle('e');
    s.toggle('e');
    expect(s.chosen()).toEqual(['b', 'd']);
  });
  it('takes a range from the last one touched, across pages, in either direction', () => {
    const s = made();
    s.toggle('e');
    s.range('b');
    expect(s.chosen()).toEqual(['b', 'c', 'd', 'e']);
    s.none();
    s.range('f'); // from b, the last touched
    expect(s.chosen()).toEqual(['b', 'c', 'd', 'e', 'f']);
  });
  it('adds and drops many, takes all and none, and inverts', () => {
    const s = made();
    s.add(['a', 'b', 'c']);
    s.drop(['b']);
    expect(s.chosen()).toEqual(['a', 'c']);
    s.invert();
    expect(s.chosen()).toEqual(['b', 'd', 'e', 'f']);
    s.all();
    expect(s.chosen()).toEqual(ids);
    s.none();
    expect(s.chosen()).toEqual([]);
  });
  it('keeps the choice through filters and another order; all and invert act on what the filters leave', () => {
    const s = made();
    s.add(['b', 'e']);
    s.setItems(['c', 'e'], ids);
    expect(s.chosen()).toEqual(['e', 'b']); // what is shown first
    expect(s.outOfSight()).toBe(1);
    s.invert();
    expect(s.chosen()).toEqual(['c', 'b']);
    s.all();
    expect(s.chosen()).toEqual(['c', 'e', 'b']);
    const back = [...ids].reverse();
    s.setItems(back);
    expect(s.chosen()).toEqual(['e', 'c', 'b']);
    expect(s.outOfSight()).toBe(0);
    s.setItems(['a']); // a host that no longer lists them
    expect(s.chosen().sort()).toEqual(['b', 'c', 'e']);
  });
  it('removes the chosen from view, brings them back, and shows only the chosen', () => {
    const s = made();
    s.add(['a', 'c']);
    s.removeChosen();
    expect(s.view()).toEqual(['b', 'd', 'e', 'f']);
    expect([s.chosen(), s.removedCount]).toEqual([[], 2]);
    s.bringBack();
    expect(s.view()).toEqual(ids);
    s.add(['b', 'f']);
    s.showOnlyChosen(true);
    s.toggle('b');
    expect(s.view()).toEqual(['b', 'f']); // the view does not move under the pointer
    s.showOnlyChosen(false);
    expect(s.view()).toEqual(ids);
  });
  it('can be limited to one, or turned off', () => {
    const one = made('one');
    one.toggle('a');
    one.toggle('c');
    one.all();
    one.invert();
    one.range('e');
    expect(one.chosen()).toEqual(['e']);
    const off = made('none');
    off.toggle('a');
    off.all();
    off.invert();
    expect(off.chosen()).toEqual([]);
  });
  it('counts pages', () => {
    expect([pageCount(0, 12), pageCount(12, 12), pageCount(13, 12)]).toEqual([1, 1, 2]);
    expect([clampPage(5, 13, 12), clampPage(-1, 13, 12)]).toEqual([1, 0]);
    expect(pageItems(ids, 1, 4)).toEqual(['e', 'f']);
  });
  it('says what is inside a lasso', () => {
    // an L shape
    const l = [
      [0, 0],
      [10, 0],
      [10, 4],
      [4, 4],
      [4, 10],
      [0, 10],
    ] as const;
    expect(inPolygon([2, 8], l)).toBe(true);
    expect(inPolygon([8, 2], l)).toBe(true);
    expect(inPolygon([8, 8], l)).toBe(false);
    expect(
      inPolygon(
        [1, 1],
        [
          [0, 0],
          [5, 5],
        ],
      ),
    ).toBe(false);
  });
});
