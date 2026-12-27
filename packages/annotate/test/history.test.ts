// The history of a shape (issue #451): what made its first draft, and each edit since, as records beside its comments.
import { describe, expect, it } from 'vitest';
import { joinRecords, readRecords } from '../src/comments.js';
import {
  edited,
  firstDraft,
  historyLine,
  historySteps,
  historyWithoutName,
  joinGone,
  madeOf,
  readGone,
  type Made,
} from '../src/history.js';
import type { Rec } from '../src/records.js';

const MODEL: Made = { source: 'pseudo', tool: 'cellpose', tool_version: '3.0.10', date: '2026-12-01' };
const ANA: Made = { source: 'human', annotator: 'Ana', date: '2026-12-02' };
const T0 = Date.UTC(2026, 11, 20, 10);

describe('a record of an edit', () => {
  it('writes out what made the voxels it replaced, without the id of the record, which a merge numbers again', () => {
    expect(
      madeOf({ id: 3, source: 'pseudo', tool: 'cellpose', tool_version: '3.0.10', date: '2026-12-01', params: { d: 1 }, confidence: 0.4 }),
    ).toEqual(MODEL);
    expect(madeOf({ source: 'human', annotator: 'Ana', date: '2026-12-02', notes: 'x' })).toEqual(ANA);
    expect(madeOf(null)).toBeNull();
    expect(madeOf({ annotator: 'Ana' })).toBeNull();
  });

  it('has the form of the comments (#475), and the readers of comments keep it', () => {
    const { records } = edited([], { shape: 'trace-1', by: 'Ben', kind: 'shape.outline', from: ANA }, new Set(), T0);
    const r = records[0]!;
    expect(r).toMatchObject({ shape: 'trace-1', by: 'Ben', at: new Date(T0).toISOString(), kind: 'shape.outline', from: ANA });
    expect(r.id).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(readRecords(records)).toEqual({ records, leftOut: 0 });
    expect(joinRecords(records, records)).toEqual(records);
  });

  it('is one for one kind of edit by one person on this page, the first, with what it replaced', () => {
    const fresh = new Set<string>();
    let l: Rec[] = [];
    for (const [kind, by] of [
      ['shape.outline', 'Ben'],
      ['shape.outline', 'Ben'],
      ['shape.name', 'Ben'],
      ['shape.outline', 'Cy'],
    ] as const) {
      const r = edited(l, { shape: 's', by, kind, from: kind === 'shape.outline' ? ANA : null }, fresh, T0);
      if (r.id) fresh.add(r.id);
      l = r.records;
    }
    expect(l.map((r) => `${r.kind} ${r.by}`)).toEqual(['shape.outline Ben', 'shape.name Ben', 'shape.outline Cy']);
    expect(l[1]!.from).toBeUndefined();
    // a record of a file is not one of this page: a new edit gets its own
    expect(edited(l, { shape: 's', by: 'Ben', kind: 'shape.outline', from: ANA }, new Set(), T0).records).toHaveLength(4);
  });

  it('comes after every record of the shape, also when a clock was ahead', () => {
    const ahead = edited([], { shape: 's', by: 'Ana', kind: 'shape.name' }, new Set(), T0 + 3600_000).records;
    const next = edited(ahead, { shape: 's', by: 'Ben', kind: 'shape.name' }, new Set(), T0).records;
    expect(Date.parse(next[1]!.at)).toBe(T0 + 3600_000 + 1);
  });

  it('of a deletion keeps what the old shape had: its id, author, created time and record', () => {
    const fresh = new Set<string>();
    const old = { id: 's', author: 'Ana', created: '2026-12-02T10:00:00.000Z', from: ANA };
    const del = edited([], { shape: 's', by: 'Ben', kind: 'shape.delete', of: old }, fresh, T0);
    expect(del.records[0]).toMatchObject({ kind: 'shape.delete', of: 's', author: 'Ana', created: '2026-12-02T10:00:00.000Z', from: ANA });
    fresh.add(del.id!);
    expect(edited(del.records, { shape: 's', by: 'Ben', kind: 'shape.delete', of: { id: 's' } }, fresh, T0).id).not.toBeNull(); // undo, then again
  });
});

describe('the history in plain words', () => {
  const step = (
    l: Rec[],
    by: string,
    kind: 'shape.outline' | 'shape.class' | 'shape.name' | 'shape.color',
    from: Made | null,
    at: number,
  ) => edited(l, { shape: 's', by, kind, from }, new Set(), at).records;

  it('the first draft is what the earliest change of the outline or the class replaced, else the record of the voxels', () => {
    let l = step([], 'Ben', 'shape.name', null, T0);
    expect(firstDraft(l, MODEL)).toEqual(MODEL); // a new name keeps the record of the voxels
    l = step(l, 'Ben', 'shape.outline', MODEL, T0 + 1000);
    l = step(l, 'Cy', 'shape.outline', { source: 'human', annotator: 'Ben', date: '2026-12-21' }, T0 + 2000);
    const now: Made = { source: 'human', annotator: 'Cy', date: '2026-12-22' }; // the shape's record is the last edit's
    expect(firstDraft(l, now)).toEqual(MODEL);
  });

  it('"Drafted by a model, edited by two people"', () => {
    let l = step([], 'Ben', 'shape.name', null, T0);
    l = step(l, 'Cy', 'shape.color', null, T0 + 1000);
    l = step(l, 'Ben', 'shape.color', null, T0 + 2000);
    expect(historyLine(l, MODEL)).toBe('Drafted by a model (cellpose 3.0.10), edited by two people.');
    expect(historyLine([], ANA)).toBe('Drafted by Ana.');
    expect(historyLine([], { source: 'human', annotator: 'anonymous' })).toBe('Drafted by a person.');
    expect(historyLine([], { source: 'consensus', annotator: 'Dee' })).toBe('Drafted by a consensus.');
    expect(historyLine(step([], 'Ben', 'shape.name', null, T0), { source: 'program', tool: 'hwseg.hier_programs.cells' })).toBe(
      'Drafted by a program (hwseg.hier_programs.cells), edited by one person.',
    );
    // names come from files: the page shows them through its own function
    expect(historyLine([], ANA, null, (s) => `[${s}]`)).toBe('Drafted by [Ana].');
  });

  it('an edit of an older file (edited_by, edited) is one edit of a kind that is not known', () => {
    const earlier = { by: 'Ben', at: '2026-12-10T10:00:00.000Z' };
    const l = step([], 'Cy', 'shape.name', null, T0);
    expect(historyLine(l, ANA, earlier)).toBe('Drafted by Ana, edited by two people.');
    expect(historySteps(l, earlier)).toEqual([
      { at: '2026-12-10T10:00:00.000Z', by: 'Ben', what: 'edited it' },
      { at: new Date(T0).toISOString(), by: 'Cy', what: 'changed the name' },
    ]);
  });

  it('lists the edits oldest first, and not the comments', () => {
    const ben = step([], 'Ben', 'shape.outline', ANA, T0); // written on another computer, earlier
    const l = [
      ...step([], 'Cy', 'shape.class', ANA, T0 + 5000),
      ...ben,
      { id: 'c'.repeat(16), shape: 's', by: 'Dee', at: new Date(T0 + 1).toISOString(), kind: 'comment.add', text: 'hi' },
    ];
    expect(historySteps(l).map((s) => `${s.by} ${s.what}`)).toEqual(['Ben changed the outline', 'Cy changed the class']);
  });
});

describe('nothing in the history decides what a shape counts for', () => {
  it('records say what happened, and carry no weight, status or truth', () => {
    const fresh = new Set<string>();
    const l = edited([], { shape: 's', by: 'Ben', kind: 'shape.outline', from: MODEL }, fresh, T0).records;
    const keys = new Set(l.flatMap((r) => Object.keys(r)));
    for (const k of ['weight', 'status', 'truth', 'accepted', 'confidence', 'source']) expect(keys.has(k)).toBe(false);
  });
});

describe('the records of shapes that are gone', () => {
  const del = (id: string, by: string, at: number) =>
    edited([], { shape: id, by, kind: 'shape.delete', of: { id, author: 'Ana', from: ANA } }, new Set(), at).records;

  it('are joined each once, whatever the order, and joining twice changes nothing', () => {
    const a = del('s1', 'Ben', T0),
      b = del('s2', 'Cy', T0 + 1);
    const ab = joinGone(a, b);
    expect(ab).toEqual(joinGone(b, a));
    expect(joinGone(ab, ab)).toEqual(ab);
    expect(ab.map((r) => r.shape)).toEqual(['s1', 's2']);
  });

  it('are read as a file has them: what breaks a rule is left out', () => {
    const good = del('s1', 'Ben', T0);
    expect(readGone([...good, { id: 'short', kind: 'shape.delete' }, 'text', null])).toEqual(good);
    expect(readGone('nothing')).toEqual([]);
  });

  it('lose their names in a copy without names: who edited, who drew the old shape, who made its voxels', () => {
    const l = [...del('s1', 'Ben', T0), ...edited([], { shape: 's2', by: 'Ana', kind: 'shape.outline', from: ANA }, new Set(), T0).records];
    const none = historyWithoutName(l);
    expect(none.map((r) => [r.by, r.author ?? null, (r.from as Made | undefined)?.annotator ?? null])).toEqual([
      ['anonymous', 'anonymous', 'anonymous'],
      ['anonymous', null, 'anonymous'],
    ]);
    expect(historyWithoutName(l, 'Ben').map((r) => r.by)).toEqual(['anonymous', 'Ana']);
  });
});

describe('the limits of the comments hold for the history too', () => {
  it('a shape keeps at most 1,000 records of other kinds, the earliest: a cut never takes the first draft away', () => {
    const fresh = new Set<string>();
    let l: Rec[] = edited([], { shape: 's', by: 'P0', kind: 'shape.outline', from: MODEL }, fresh, T0).records;
    for (let i = 1; i < 1100; i++) l = [...l, ...edited([], { shape: 's', by: `P${i}`, kind: 'shape.name' }, fresh, T0 + i).records];
    const kept = readRecords(l).records;
    expect(kept).toHaveLength(1000);
    expect(firstDraft(kept, null)).toEqual(MODEL);
  });
});
