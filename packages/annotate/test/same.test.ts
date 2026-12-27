// One shape in several files (issue #469): its copies hold the same records. The cases are those of hwseg.labels join_same_shapes
// (tests/fixtures/history/same.json, tests/test_same_shape.py).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { joinCopies, joinSame, readRecords, sameShapes, shapeKey } from '../src/comments.js';

type Ann = { id: string; author?: string; created?: string; properties: Record<string, unknown> };
const SAME = JSON.parse(readFileSync(new URL('../../../tests/fixtures/history/same.json', import.meta.url), 'utf8')) as {
  cases: { name: string; annotations: Ann[]; want: Ann[] }[];
};
const byId = (l: readonly Ann[]) => [...l].sort((a, b) => (a.id < b.id ? -1 : 1));

describe('copies of one shape', () => {
  for (const c of SAME.cases)
    it(`are joined as hwseg.labels joins them: ${c.name}`, () => {
      expect(joinSame(c.annotations)).toEqual(c.want);
      expect(byId(joinSame([...c.annotations].reverse()))).toEqual(byId(c.want));
      expect(joinSame(c.want)).toEqual(c.want);
    });

  it('are the same id in their files, the same author and the same time it was drawn; a missing one makes it only itself', () => {
    const a = { id: 'ana/s1', author: 'Ana', created: '2026-12-21T10:00:00.000Z', same: 's1' };
    expect(shapeKey(a)).toBe(shapeKey({ ...a, id: 'ben/s1' }));
    expect(shapeKey({ ...a, same: undefined })).not.toBe(shapeKey({ ...a, id: 'ben/s1', same: undefined }));
    expect(shapeKey({ ...a, author: 'anonymous' })).not.toBe(shapeKey(a));
    expect(shapeKey({ ...a, created: '' })).toBeNull();
    const twins = sameShapes([a, { ...a, id: 'ben/s1' }, { ...a, id: 'cara/s1', author: 'Cara' }]);
    expect([...twins]).toEqual([
      ['ana/s1', ['ana/s1', 'ben/s1']],
      ['ben/s1', ['ana/s1', 'ben/s1']],
    ]);
  });

  it('join their records as a file is read: the result is what readRecords keeps, in any order, and again the same', () => {
    const one = SAME.cases[0]!.annotations.map((a) => a.properties.records);
    const joined = joinCopies(one);
    expect(joinCopies([...one].reverse())).toEqual(joined);
    expect(joinCopies([joined, joined])).toEqual(joined);
    expect(readRecords(joined).records).toEqual(joined);
    expect(joinCopies([undefined, 'not a list', null])).toEqual([]);
  });
});
