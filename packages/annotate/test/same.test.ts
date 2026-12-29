// One shape in several files (issue #469): its copies hold the same comments, and each its own history. The cases are those of
// allineate.labels join_same_shapes (tests/fixtures/history/same.json, tests/test_same_shape.py).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { joinCopies, joinSame, readRecords, sameShapes, shapeKey, type Rec } from '../src/comments.js';

type Ann = { id: string; author?: string; created?: string; properties: Record<string, unknown> };
const SAME = JSON.parse(readFileSync(new URL('../../../tests/fixtures/history/same.json', import.meta.url), 'utf8')) as {
  cases: { name: string; annotations: Ann[]; want: Ann[] }[];
};
const byId = (l: readonly Ann[]) => [...l].sort((a, b) => (a.id < b.id ? -1 : 1));

describe('copies of one shape', () => {
  for (const c of SAME.cases)
    it(`are joined as allineate.labels joins them: ${c.name}`, () => {
      expect(joinSame(c.annotations)).toEqual(c.want);
      expect(byId(joinSame([...c.annotations].reverse()))).toEqual(byId(c.want));
      expect(joinSame(c.want)).toEqual(c.want);
    });

  it('are the same id in their files, the same author (none for a model) and the same time it was drawn; without an id or a time it is only itself', () => {
    const a = { id: 'ana/s1', author: 'Ana', created: '2026-12-21T10:00:00.000Z', same: 's1' };
    expect(shapeKey(a)).toBe(shapeKey({ ...a, id: 'ben/s1' }));
    expect(shapeKey({ ...a, same: undefined })).not.toBe(shapeKey({ ...a, id: 'ben/s1', same: undefined }));
    expect(shapeKey({ ...a, author: 'anonymous' })).not.toBe(shapeKey(a));
    expect(shapeKey({ ...a, author: undefined })).toBe(shapeKey({ ...a, id: 'ben/s1', author: '' }));
    expect(shapeKey({ ...a, created: '' })).toBeNull();
    expect(shapeKey({ ...a, id: 'roi1', same: 'circle' })).not.toBe(shapeKey({ ...a, id: 'roi2', same: 'circle' })); // not its id nor its end
    const twins = sameShapes([a, { ...a, id: 'ben/s1' }, { ...a, id: 'cara/s1', author: 'Cara' }]);
    expect([...twins]).toEqual([
      ['ana/s1', ['ana/s1', 'ben/s1']],
      ['ben/s1', ['ana/s1', 'ben/s1']],
    ]);
  });

  it('join their comments as a file is read, each with its own history, in any order, and again the same', () => {
    const one = SAME.cases[0]!.annotations.map((a) => a.properties.records);
    const joined = joinCopies(one)!;
    expect(joinCopies([...one].reverse())!.lists).toEqual([...joined.lists].reverse());
    expect(joinCopies(joined.lists)).toEqual({ lists: joined.lists, leftOut: [0, 0] });
    for (const l of joined.lists) expect(readRecords(l).records).toEqual(l);
    expect(joinCopies([undefined, 'not a list'])).toEqual({ lists: [[], []], leftOut: [0, 1] });
  });

  it('are not joined when together they would have more comments than a shape can have: each keeps its own', () => {
    const many = (who: string, n: number): Rec[] =>
      Array.from({ length: n }, (_, i) => ({
        id: `${who}${String(i).padStart(8, '0')}`,
        shape: 's1',
        by: who,
        at: '2026-12-22T10:00:00.000Z',
        kind: 'comment.add',
        text: `${who} ${i}`,
      }));
    expect(joinCopies([many('ana', 150), many('ben', 150)])).toBeNull();
    expect(joinCopies([many('ana', 100), many('ben', 100)])!.lists[0]).toHaveLength(200);
    const copies = SAME.cases[0]!.annotations.map((a, i) => ({
      ...a,
      properties: { ...a.properties, records: many(['ana', 'ben'][i]!, 150) },
    }));
    expect(joinSame(copies).map((a) => a.properties.records)).toEqual(copies.map((a) => a.properties.records));
  });
});
