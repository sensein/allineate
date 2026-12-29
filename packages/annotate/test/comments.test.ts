import { describe, expect, it } from 'vitest';
import {
  act,
  COMMENT_LIMITS,
  commentsIn,
  commentsText,
  countComments,
  earlierIn,
  isRec,
  joinAll,
  joinRecords,
  limitFile,
  newId,
  NO_NAME,
  readRecords,
  rename,
  takeIn,
  threadsOf,
  timeAfter,
  withoutName,
  awayText,
  readTalk,
  recordsForView,
  stillAway,
  withoutTalk,
  withRecordsIn,
  type CommentAct,
  type Rec,
} from '../src/index.js';

/** the same numbers every time */
function dice(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { below: (n: number) => Math.floor(next() * n), pick: <T>(x: readonly T[]): T => x[Math.floor(next() * x.length)]! };
}
type Dice = ReturnType<typeof dice>;
const T0 = Date.UTC(2026, 11, 25, 12);
const SHAPE = 'trace-1';
const id = (n: number) => `id-${String(n).padStart(6, '0')}`;
const small = { text: 40, shape: 6, file: 10, others: 5 };

/** one person writes on a copy: comments, replies, edits, deletions, resolved and opened again */
function writes(d: Dice, start: Rec[], by: string, steps: number, ids: { n: number }): Rec[] {
  let list = start;
  for (let i = 0; i < steps; i++) {
    const all = list.filter((r) => r.kind === 'comment.add').map((r) => r.id);
    const of = d.pick(all);
    const text = `text ${d.below(1000)}`;
    const what = d.below(10);
    const a: CommentAct =
      !of || what < 4
        ? { op: 'add', text, ...(of && what % 2 ? { to: of } : {}) }
        : what < 6
          ? { op: 'edit', of, text }
          : { op: what < 7 ? 'delete' : what < 9 ? 'resolve' : 'open', of };
    try {
      // clocks that go back, stand still or are ahead
      list = act(list, SHAPE, by, a, { now: T0 + (d.below(9) - 4) * 1000, id: id(ids.n++), lim: { ...small, shape: 50 } });
    } catch {
      // the comment was deleted
    }
  }
  return list;
}
const say = (list: Rec[], a: CommentAct, by = 'Ana', now = T0) => act(list, SHAPE, by, a, { now });

describe('joining two copies', () => {
  it('gives the same in any order, however often, with and without names, also over the limits', () => {
    for (let seed = 0; seed < 400; seed++) {
      const d = dice(seed);
      const ids = { n: 0 };
      const base = writes(d, [], 'Ana', d.below(8), ids);
      const copies = ['Ana', 'Ben', 'Chris', 'Ana'].map((by) => {
        const c = writes(d, base, by, d.below(8), ids);
        const saved = d.below(3) === 0 ? withoutName(c, d.below(2) ? by : undefined) : c;
        return readRecords(JSON.parse(JSON.stringify(saved)), small).records; // through a file, cut to the limit
      });
      const [a, b, c, e] = copies as [Rec[], Rec[], Rec[], Rec[]];
      const j = (x: Rec[], y: Rec[]) => joinRecords(x, y, small);
      const all = j(j(j(a, b), c), e);
      expect(j(a, b)).toEqual(j(b, a));
      expect(j(e, j(c, j(b, a)))).toEqual(all);
      expect(j(j(a, c), j(e, b))).toEqual(all);
      expect(j(all, all)).toEqual(all);
      expect(j(all, b)).toEqual(all);
      expect(readRecords(all, small)).toEqual({ records: all, leftOut: 0 });
      expect(JSON.stringify(j(j(b, e), j(a, c)))).toBe(JSON.stringify(j(j(b, e), j(a, c)))); // and the threads can be shown
      expect(threadsOf(all).every((t) => [t.head, ...t.replies].every((r) => (r.text === null) === !!r.gone))).toBe(true);
    }
  });

  // not covered: both at once, a comment with the time of another copy changed by hand on a shape over the limit (comments.ts, `standing`)
  it.each([
    ['over the limit', small, false],
    ['with other times for one comment', { ...small, shape: 99 }, true],
  ])('also when records were made to disturb it, the same ids with other texts and targets: %s', (_, lim, times) => {
    for (let seed = 0; seed < 600; seed++) {
      const d = dice(seed + 10_000);
      const odd = (): unknown => {
        const n = d.below(d.pick([3, 9]));
        const kind = d.pick([
          'comment.add',
          'comment.add',
          'comment.add',
          'comment.edit',
          seed % 3 ? 'comment.edit' : 'comment.delete',
          'thread.resolve',
          'thread.open',
          'shape.outline',
          'x',
          7,
        ]);
        const r: Record<string, unknown> = {
          id: id(kind === 'comment.add' ? n : 100 + d.below(2)),
          shape: d.pick(['trace-1', 'trace-2']),
          by: d.pick(['Ana', 'Ben', NO_NAME]),
          at: new Date(T0 + (kind === 'comment.add' && !times ? n % 4 : d.below(4))).toISOString(),
          kind,
        };
        r.text = d.below(9) ? d.pick(['a', 'b', '\u{1f9e0}', '\uffee']) : d.pick(['x'.repeat(41), '', 5, undefined]);
        if (kind === 'comment.add') r.to = d.below(9) ? d.pick([undefined, id(d.below(9))]) : 'no';
        else r.of = d.below(9) ? id(d.below(3)) : d.pick(['no', undefined]);
        return r;
      };
      const [a, b, c] = [0, 1, 2].map(() => readRecords(Array.from({ length: d.below(40) }, odd), lim).records) as [Rec[], Rec[], Rec[]];
      const j = (x: Rec[], y: Rec[]) => joinRecords(x, y, lim);
      const all = j(j(a, b), c);
      for (const x of [j(j(c, b), a), j(j(a, c), b), j(b, j(c, a)), j(all, a), j(all, all)]) expect(x).toEqual(all);
      expect(readRecords(all, lim).records).toEqual(all);
      for (const t of threadsOf(all))
        for (const x of [t.head, ...t.replies]) expect(x.text === null || typeof x.text === 'string').toBe(true);
    }
  });

  it('of two copies the larger text stays, in the order that Python has too', () => {
    const r = (text: string): Rec => ({
      id: 'aaaaaaaa',
      shape: SHAPE,
      by: 'Ana',
      at: '2026-12-25T12:00:00.000Z',
      kind: 'comment.add',
      text,
    });
    for (const [a, b] of [
      ['a', 'b'],
      ['a', 'ab'],
      ['\uffee', '\u{1f9e0}'],
      ['\u{1f9e0}', '\u{1f9e1}'],
    ] as const)
      expect([joinRecords([r(a)], [r(b)]), joinRecords([r(b)], [r(a)])]).toEqual([[r(b)], [r(b)]]);
  });

  it('the name comes back from a copy that has it, and a deleted text does not', () => {
    const a = say([], { op: 'add', text: 'cut off?' });
    const nameless = withoutName(a);
    expect(nameless[0]!.by).toBe(NO_NAME);
    expect(joinRecords(nameless, a)).toEqual(a);
    expect(joinRecords(a, nameless)).toEqual(a);
    const gone = say(a, { op: 'delete', of: a[0]!.id });
    expect(joinRecords(a, gone)).toEqual(gone);
    expect(JSON.stringify(joinRecords(a, gone))).not.toMatch(/cut off/);
    // an edit on the other side does not bring it back, whatever its time
    const later = say(a, { op: 'edit', of: a[0]!.id, text: 'new' }, 'Ana', T0 + 1e6);
    expect(joinRecords(gone, later)).toEqual(gone);
  });
});

describe('what a list keeps', () => {
  it('an older text is gone after an edit, and the last edit counts', () => {
    const a = say([], { op: 'add', text: 'first' });
    const of = a[0]!.id;
    const b = say(say(a, { op: 'edit', of, text: 'second' }, 'Ana', T0 + 5), { op: 'edit', of, text: 'third' }, 'Ana', T0 - 9999);
    expect(b).toHaveLength(2);
    expect(JSON.stringify(b)).not.toMatch(/first|second/);
    expect(threadsOf(b)[0]!.head).toMatchObject({ text: 'third', by: 'Ana', edited: { by: 'Ana' } });
  });
  it('a later act counts as later, also when the clock is behind', () => {
    const a = say([], { op: 'add', text: 'x' }, 'Ben', T0 + 3_600_000);
    const b = say(a, { op: 'resolve', of: a[0]!.id }, 'Ana', T0);
    const c = say(b, { op: 'open', of: a[0]!.id }, 'Ana', T0);
    expect([a, b, c].map((l) => threadsOf(l)[0]!.resolved)).toEqual([null, { by: 'Ana', at: '2026-12-25T13:00:00.001Z' }, null]);
    expect(timeAfter([{ ...a[0]!, at: '2099-12-31T23:59:59.999Z' }], T0)).toBe('2099-12-31T23:59:59.999Z');
  });
  it('kinds that are not known here stay, with every field', () => {
    const r = {
      id: newId(),
      shape: SHAPE,
      by: 'Ana',
      at: '2026-12-25T12:00:00.000Z',
      kind: 'shape.outline',
      made: { name: 'm', version: 3 },
    };
    expect(readRecords([r])).toEqual({ records: [r], leftOut: 0 });
    expect(say([r], { op: 'add', text: 'x' })).toContainEqual(r);
  });
});

describe('threads', () => {
  it('one level of replies; a deleted comment keeps its place', () => {
    let l = say([], { op: 'add', text: 'head' });
    const head = l[0]!.id;
    l = say(l, { op: 'add', text: 'reply', to: head }, 'Ben');
    const reply = l.find((r) => r.to === head)!.id;
    l = say(l, { op: 'add', text: 'to the reply', to: reply });
    expect(threadsOf(l)).toHaveLength(1);
    expect(threadsOf(l)[0]!.replies.map((c) => c.text)).toEqual(['reply', 'to the reply']);
    l = say(l, { op: 'delete', of: head });
    expect(threadsOf(l)[0]!.head).toMatchObject({ text: null, gone: { by: 'Ana' } });
    expect(countComments(l)).toEqual({ comments: 2, open: 1 });
    l = say(l, { op: 'resolve', of: head });
    expect(countComments(l)).toEqual({ comments: 2, open: 0 });
    for (const t of threadsOf(l)[0]!.replies) l = say(l, { op: 'delete', of: t.id });
    expect(threadsOf(l)[0]!.replies.map((c) => c.text)).toEqual([null, null]);
    expect(countComments(l)).toEqual({ comments: 0, open: 0 });
    expect(() => say(l, { op: 'edit', of: head, text: 'x' })).toThrow('no longer there');
  });
});

describe('limits', () => {
  it('a record that breaks a rule is left out whole, with what is about it', () => {
    const [ok] = say([], { op: 'add', text: 'x' }) as [Rec];
    expect(isRec(ok)).toBe(true);
    const at = '2026-12-25T12:00:01.000Z';
    const bad: unknown[] = [
      null,
      7,
      'text',
      [ok],
      { ...ok, id: 'short' },
      { ...ok, id: 'has a space in it' },
      { ...ok, shape: '' },
      { ...ok, by: 'x'.repeat(201) },
      { ...ok, at: '2026-12-25T12:00:00Z' },
      { ...ok, at: '2026-02-30T12:00:00.000Z' },
      { ...ok, at: '9999-12-25T12:00:00.000Z' },
      { ...ok, kind: 'comment' },
      { ...ok, kind: '__proto__.x' },
      { ...ok, text: '' },
      { ...ok, text: 'x'.repeat(4001) },
      { ...ok, text: 'half \ud83e' },
      { ...ok, text: undefined }, // nothing took its text away
      { ...ok, to: 'no' },
      { ...ok, more: 0.5 },
      { ...ok, more: [[[[[1]]]]] },
      { ...ok, more: 'x'.repeat(10_001) },
      { ...ok, id: newId(), kind: 'comment.edit', at, text: 'y', of: 'not-there-at-all' },
      { ...ok, id: newId(), kind: 'thread.resolve', at },
    ];
    for (const b of bad) expect(readRecords([b]), JSON.stringify(b)?.slice(0, 80)).toEqual({ records: [], leftOut: 1 });
    expect(readRecords([...bad.slice(0, 13), ok, ok])).toEqual({ records: [ok], leftOut: 13 });
    expect(readRecords({ length: 1 })).toEqual({ records: [], leftOut: 1 });
    expect(readRecords(undefined)).toEqual({ records: [], leftOut: 0 });
  });
  it('4,000 characters are counted as characters, and the page writes no more', () => {
    const brain = '\u{1f9e0}'.repeat(COMMENT_LIMITS.text);
    expect(readRecords(say([], { op: 'add', text: brain })).leftOut).toBe(0);
    expect(() => say([], { op: 'add', text: `${brain}x` })).toThrow('up to 4,000 characters');
    expect(() => say([], { op: 'add', text: ' \n ' })).toThrow('needs a text');
    expect(say([], { op: 'add', text: ' a\r\nb ' })[0]!.text).toBe('a\nb');
    expect(say([], { op: 'add', text: 'x' }, 'n'.repeat(999))[0]!.by).toHaveLength(200);
    expect(say([], { op: 'add', text: 'x' }, '')[0]!.by).toBe(NO_NAME);
  });
  it('the earliest comments of a shape and of a file stay', () => {
    let l: Rec[] = [];
    for (let i = 0; i < 200; i++) l = act(l, SHAPE, 'Ana', { op: 'add', text: `n ${i}` }, { now: T0 + i });
    expect(() => say(l, { op: 'add', text: 'one more' })).toThrow('200 comments');
    const mine = act([], SHAPE, 'Ben', { op: 'add', text: 'early' }, { now: T0 - 1 });
    const both = joinRecords(l, mine);
    expect(both.filter((r) => r.kind === 'comment.add')).toHaveLength(200);
    expect([both[0]!.text, both.at(-1)!.text]).toEqual(['early', 'n 198']);
    const more = [...l, { ...mine[0]!, at: new Date(T0 + 999).toISOString() }];
    expect(readRecords(more)).toEqual({ records: l, leftOut: 1 });
    const cut = limitFile([l.slice(0, 5), mine, l.slice(5, 20)], small);
    expect(cut.leftOut).toBe(11);
    expect(cut.lists.map((x) => x.length)).toEqual([5, 1, 4]);
  });
});

describe('what a document says of its comments', () => {
  it('counts what stands, and names go only where they were written here', () => {
    let l = say([], { op: 'add', text: 'one' }, NO_NAME);
    l = say(l, { op: 'add', text: 'two' }, NO_NAME);
    l = say(l, { op: 'add', to: l[0]!.id, text: 'three' }, NO_NAME);
    expect(commentsIn([{ properties: { records: l } }, { properties: {} }, null, { properties: { records: [] } }])).toEqual({
      comments: 3,
      shapes: 1,
    });
    l = say(l, { op: 'delete', of: l[0]!.id });
    expect(commentsText(commentsIn([{ properties: { records: l } }]))).toBe('2 comments on 1 shape');
    const [gone, two, three] = l.filter((r) => r.kind === 'comment.add') as [Rec, Rec, Rec];
    const named = rename(l, new Set([gone.id, two.id, l.find((r) => r.kind === 'comment.delete')!.id]), NO_NAME, 'Ana');

    expect(named.filter((r) => r.by === 'Ana').map((r) => r.id)).toEqual([gone.id, two.id, l.find((r) => r.kind === 'comment.delete')!.id]);
    expect(named.find((r) => r.id === three.id)).toBe(three);
    expect(readRecords(named)).toEqual({ records: named, leftOut: 0 });
  });
});

describe('the comments of a file', () => {
  const text = (l: readonly Rec[]) => threadsOf(l).map((t) => t.head.text);
  const start = say([], { op: 'add', text: 'this is CA 1' }, 'Ana');
  const of = start[0]!.id;

  it('nobody loses a comment when there would be too many: over, and it is not to be taken', () => {
    let old: Rec[] = [];
    for (let i = 0; i < COMMENT_LIMITS.shape; i++) old = say(old, { op: 'add', text: `old ${i}` }, 'Ben', T0 - 1e9 + i);
    expect(takeIn(start, old).over).toBe(true);
    expect(takeIn(start, old.slice(0, -1))).toMatchObject({
      over: false,
      news: { added: Array(199).fill('Ben'), changed: [], deleted: [], deletedByOther: [] },
    });
    const half = (by: string) => Array.from({ length: 150 }).reduce<Rec[]>((l, _, i) => say(l, { op: 'add', text: `${i}` }, by), []);
    expect(takeIn(half('Ana'), half('Ben')).over).toBe(true);
    expect(joinAll(half('Ana'), half('Ben'))).toHaveLength(300);
    const other = Array.from({ length: COMMENT_LIMITS.others + 1 }, (_, i) => ({ ...start[0]!, id: id(i), kind: 'shape.outline' }));
    expect(takeIn(start, other).over).toBe(true);
  });
  it('a changed text is counted with its writer, and the earlier one stays', () => {
    const byHand = [{ ...start[0]!, text: 'z: it is NOT CA 1' }];
    const edited = say(start, { op: 'edit', of, text: 'CA 3' }, 'Ana', T0 + 5);
    for (const [file, now] of [
      [byHand, 'z: it is NOT CA 1'],
      [edited, 'CA 3'],
    ] as const) {
      const r = takeIn(start, file);
      expect(r.news).toEqual({ added: [], changed: ['Ana'], deleted: [], deletedByOther: [], threads: 0 });
      expect(threadsOf(r.records)[0]!.head).toMatchObject({ text: now, was: [{ by: 'Ana', at: start[0]!.at, text: 'this is CA 1' }] });
      // through a file, and taken again: nothing more happens
      expect(readRecords(JSON.parse(JSON.stringify(r.records)))).toEqual({ records: r.records, leftOut: 0 });
      expect(takeIn(r.records, file)).toEqual({
        records: r.records,
        news: { added: [], changed: [], deleted: [], deletedByOther: [], threads: 0 },
        over: false,
      });
    }
  });
  it('two people who take the same file have the same records', () => {
    const file = say(start, { op: 'edit', of, text: 'CA 3' }, 'Ana', T0 + 5);
    const mine = takeIn(start, file).records;
    expect(joinRecords(mine, takeIn(start, file).records)).toEqual(mine);
  });
  // these texts have a space, which no record id has: a random id can hold the letters "CA1" (newId), and failed this check by chance
  const noText = (l: readonly Rec[]) => expect(JSON.stringify(l)).not.toMatch(/CA 1|CA 3/);
  it('the writer deletes a comment: its texts go from the copy of a colleague, too, and never come back', () => {
    const edited = say(start, { op: 'edit', of, text: 'CA 3' }, 'Ana', T0 + 5);
    const ben = takeIn(start, edited).records; // he has both texts
    expect(threadsOf(ben)[0]!.head.was).toHaveLength(1);
    const ana = say(edited, { op: 'delete', of }, 'Ana', T0 + 9);
    noText(ana);
    // she takes his comments in before he has her deletion
    const early = takeIn(ana, ben);
    expect(early.records).toEqual(ana);
    expect(joinRecords(ana, ben)).toEqual(ana);
    // he takes hers in, and it goes back to her
    const r = takeIn(ben, ana);
    expect(r.news).toEqual({ added: [], changed: [], deleted: ['Ana'], deletedByOther: [], threads: 0 });
    noText(r.records);
    expect(threadsOf(r.records)[0]!.head).toMatchObject({ text: null, gone: { by: 'Ana', at: new Date(T0 + 9).toISOString() } });
    expect(countComments(r.records)).toEqual({ comments: 0, open: 0 });
    expect(takeIn(ana, r.records)).toMatchObject({ records: ana, news: { added: [], changed: [], deleted: [] } });
    // a third person with an old copy, and the same without names
    for (const old of [start, edited, ben, withoutName(ben)]) noText(takeIn(r.records, old).records);
    noText(takeIn(ben, withoutName(ana)).records);
    noText(takeIn(withoutName(ben), ana).records);
  });
  it('a file changed by hand does not bring back what the writer deleted here', () => {
    const ana = say(say(start, { op: 'edit', of, text: 'CA 3' }, 'Ana', T0 + 5), { op: 'delete', of }, 'Ana', T0 + 9);
    const add = { ...start[0]!, by: 'Zed' };
    const gone = ana.find((r) => r.kind === 'comment.delete')!;
    const was = { ...start[0]!, kind: 'comment.was', of, text: 'CA 1' };
    const early = '2026-01-01T00:00:00.000Z';
    for (const file of [
      [add, was],
      [{ ...add, at: early }, was],
      [add, { ...was, id: newId(), by: NO_NAME }],
      [add, { ...gone, by: 'Zed' }, was],
      [add, { ...gone, by: 'Ben', at: early }, was],
      [start[0]!, { ...gone, id: newId(), by: 'Zed', at: early }, was],
      [start[0]!, { ...gone, id: newId(), own: undefined, by: 'Ben', at: early }, was],
      [add, { ...gone, id: newId(), kind: 'comment.edit', text: 'CA 1', by: 'Zed' }],
      [add, { ...gone, id: newId(), kind: 'comment.other', text: 'CA 1' }],
      [add, { ...gone, id: newId(), own: undefined, kind: 'thread.resolve', note: 'CA 1' }],
    ] as Rec[][]) {
      const read = readRecords(JSON.parse(JSON.stringify(file))).records;
      expect(read.length).toBeGreaterThan(0);
      const r = takeIn(ana, read);
      expect(r.records).toEqual(ana);
      expect(r.news).toEqual({ added: [], changed: [], deleted: [], deletedByOther: [], threads: 0 });
    }
    // a thread can still be resolved, and answered
    const more = say(say(start, { op: 'resolve', of }, 'Ben', T0 + 3), { op: 'add', to: of, text: 'yes' }, 'Ben', T0 + 4);
    const r = takeIn(ana, more);
    expect(r.news).toMatchObject({ added: ['Ben'], threads: 1 });
    noText(r.records);
  });
  it('somebody else deletes it: it says who, and the text stays as an earlier one until the person removes it', () => {
    const byBen = say(start, { op: 'delete', of }, 'Ben', T0 + 9);
    const r = takeIn(start, byBen);
    expect(r.news).toEqual({ added: [], changed: [], deleted: [], deletedByOther: ['Ana'], threads: 0 });
    expect(threadsOf(r.records)[0]!.head).toMatchObject({ text: null, gone: { by: 'Ben' }, was: [{ text: 'this is CA 1' }] });
    expect(earlierIn([{ properties: { records: r.records } }])).toBe(1);
    noText(say(r.records, { op: 'forget', of }));
    // then the writer does, too: the text goes, and it is counted
    const both = takeIn(r.records, say(start, { op: 'delete', of }, 'Ana', T0 + 20));
    expect(both.news.deleted).toEqual(['Ana']);
    noText(both.records);
    expect(threadsOf(both.records)[0]!.head.gone).toMatchObject({ by: 'Ana' });
  });
  it("a deletion that says it is the writer's, under another name, is not", () => {
    const forged = say(start, { op: 'delete', of }, 'Ben').map((r) => (r.kind === 'comment.delete' ? { ...r, own: true } : r));
    expect(takeIn(start, forged).news).toMatchObject({ deleted: [], deletedByOther: ['Ana'] });
    expect(readRecords([start[0], { ...forged.find((r) => r.kind === 'comment.delete')!, own: 'yes' }]).leftOut).toBe(1);
  });
  it('a person with another name now, or with none, deletes the comment as its writer', () => {
    const byId = (list: Rec[], by: string) => act(list, SHAPE, by, { op: 'delete', of: list[0]!.id }, { now: T0 + 9, wrote: true });
    expect(threadsOf(byId(start, 'Ana B.'))[0]!.head.gone).toMatchObject({ by: 'Ana' });
    const nameless = say([], { op: 'add', text: 'this is CA 1' }, NO_NAME);
    noText(takeIn(nameless, byId(nameless, NO_NAME)).records);
    noText(takeIn(nameless, byId(nameless, 'Ana')).records);
  });
  it('new ones and resolved threads are counted; what is newer here is not changed', () => {
    const newer = say(start, { op: 'edit', of, text: 'here' }, 'Ana', T0 + 9);
    const file = say(say(start, { op: 'edit', of, text: 'there' }, 'Ana', T0 + 5), { op: 'resolve', of }, 'Ben', T0 + 6);
    const r = takeIn(newer, say(file, { op: 'add', text: 'new' }, 'Ben', T0 + 7));
    expect(r.news).toEqual({ added: ['Ben'], changed: [], deleted: [], deletedByOther: [], threads: 1 });
    expect(text(r.records)).toEqual(['here', 'new']);
  });
});

describe('small things', () => {
  it('a field may have a name that every object has', () => {
    const r = { ...say([], { op: 'add', text: 'x' })[0]!, constructor: 'me' } as unknown as Rec;
    const { constructor: _, ...plain } = r;
    void _;
    for (const l of [
      [r, plain],
      [plain, r],
    ])
      expect(readRecords(l)).toEqual({ records: [r], leftOut: 0 });
  });
  it('one wrong date does not date the comments after it', () => {
    const far = [{ ...say([], { op: 'add', text: 'x' })[0]!, at: '2090-01-01T00:00:00.000Z' }];
    const l = say(far, { op: 'add', text: 'y' });
    expect(l.find((r) => r.text === 'y')!.at).toBe(new Date(T0).toISOString());
    const reply = say(far, { op: 'add', text: 'z', to: far[0]!.id }).find((r) => r.text === 'z')!; // it has to follow its comment
    expect(reply.at).toBe('2090-01-01T00:00:00.001Z');
  });
  it('at the end of all dates an act is refused, not lost', () => {
    const last = [{ ...say([], { op: 'add', text: 'x' })[0]!, at: '2099-12-31T23:59:59.999Z' }];
    const of = last[0]!.id;
    expect(() => say(last, { op: 'resolve', of })).toThrow('nothing can follow it');
    expect(() => say(last, { op: 'edit', of, text: 'y' })).toThrow('nothing can follow it');
    expect(threadsOf(say(last, { op: 'delete', of }))[0]!.head.text).toBeNull();
    expect(say(last, { op: 'add', text: 'y' })).toHaveLength(2);
  });
});

describe('the comments that a tab keeps for a reload (#506)', () => {
  it('puts the records of a newer file into the text of a loaded one, and changes nothing else', () => {
    const rec = { id: 'a1', shape: 's', by: 'Ana', at: '2026-12-26T10:00:00.000Z', kind: 'comment.add' } as Rec;
    const old = { ...rec, text: 'Gone.' };
    const lab = {
      annotations: [{ id: 's', properties: { fill: true, records: [old] } }, { id: 't', properties: { records: [old] } }, { id: 'u' }],
      version: { number: 1 },
    };
    const want = {
      ...lab,
      annotations: [{ id: 's', properties: { fill: true, records: [rec] } }, { id: 't', properties: {} }, { id: 'u' }],
    };
    const of = new Map([
      ['s', [rec]],
      ['t', []],
    ]);
    expect(JSON.parse(withRecordsIn(JSON.stringify(lab), of))).toEqual(want);
    const project = { schema: 'allineate.project', labels: lab };
    expect(JSON.parse(withRecordsIn(JSON.stringify(project), of))).toEqual({ ...project, labels: want });
    expect(withRecordsIn('{"annotations":[null,{}]}', of)).toBe('{"annotations":[null,{}]}');
  });
  const say = (l: readonly Rec[], by: string, a: CommentAct) => act(l, 'shape001', by, a);
  const first = say([], 'Ana', { op: 'add', text: 'Stays.' });
  const both = say(first, 'Ana', { op: 'add', text: 'Goes.' });
  const id = both.find((r) => r.text === 'Goes.')!.id;
  const text = (v: unknown) => JSON.stringify(v);
  const taken = takeIn(both, say(both, 'Ben', { op: 'delete', of: id })).records;
  it('are the saved ones', () => {
    expect(recordsForView(both)).toEqual({ records: both, earlier: [], changed: false });
    const more = say(both, 'Ana', { op: 'add', text: 'Not saved.' });
    expect(recordsForView(both, more)).toEqual({ records: both, earlier: [], changed: false });
  });
  it('never have the text of a deleted comment, saved or not, and say who deleted it', () => {
    const now = say(both, 'Ana', { op: 'delete', of: id });
    const v = recordsForView(both, now);
    expect(text(v)).not.toContain('Goes.');
    expect(threadsOf(v.records)[1]!.head).toMatchObject({ by: 'Ana', text: null, gone: { by: 'Ana' } });
    expect(v).toMatchObject({ changed: true, earlier: [] });
    expect(recordsForView(now)).toEqual({ records: now, earlier: [], changed: false });
    const edited = say(both, 'Ana', { op: 'edit', of: id, text: 'Goes, too.' });
    expect(text(recordsForView(edited, say(edited, 'Ana', { op: 'delete', of: id })))).not.toMatch(/Goes[.,]/); // a random id can have "Goes" in it
  });
  it('name the earlier text of a comment that somebody else deleted, saved or not: it is not kept', () => {
    expect(text(taken)).toContain('Goes.');
    for (const saved of [taken, both]) {
      const v = recordsForView(saved, taken);
      expect(text(v)).not.toContain('Goes.');
      expect(v.earlier).toEqual([`${id} ${id}`]);
      expect(v.changed).toBe(saved === both);
    }
    const other = takeIn(both, say(both, 'Ben', { op: 'edit', of: id, text: 'New.' })).records;
    expect(recordsForView(other)).toEqual({ records: other, earlier: [], changed: false });
    // the person removed that earlier text, and did not save
    const without = recordsForView(other, say(other, 'Ana', { op: 'forget', of: id }));
    expect(text(without)).not.toContain('Goes.');
    expect(without).toMatchObject({ changed: true, earlier: [] });
  });
  const kept = { asset: 'x', of: [['s1', both] as [string, Rec[]]], changed: ['s1'], mine: [id], away: null };
  it('are checked when they are read, and what cannot be read is not passed over', () => {
    expect(readTalk(JSON.parse(text(kept)))).toEqual(kept);
    for (const v of [null, undefined, 3, 'x']) expect(readTalk(v)).toBeNull();
    const none = { asset: null, of: [], changed: [], mine: [], away: null };
    expect(readTalk({ asset: 1, of: 3, changed: 'x', mine: [4], away: { comments: -1, earlier: 'x', sets: -2 } })).toEqual(none);
    const odd = readTalk({ ...kept, of: [['s1', [...both, { kind: 'comment.add' }]]] })!;
    expect(odd.of).toEqual(kept.of);
    expect(odd.away).toEqual({ comments: [], earlier: [], sets: 0, unknown: true });
  });
  it('are missing until a file brings the same ones', () => {
    const away = withoutTalk({ ...kept, of: [['s1', taken]] })!.away!;
    expect(away).toEqual({ comments: [first[0]!.id], earlier: [`${id} ${id}`], sets: 0 });
    expect(withoutTalk({ ...kept, of: [['s1', taken]], away })!.away).toEqual(away); // each once
    expect(withoutTalk({ ...kept, of: [] })!.away).toBeNull();
    expect(stillAway(away, [])).toEqual(away);
    expect(stillAway(away, [say([], 'Eve', { op: 'add', text: 'Another one.' })])).toEqual(away);
    expect(stillAway(away, [first])).toEqual({ ...away, comments: [] });
    expect(stillAway(away, [taken])).toBeNull();
    expect(stillAway({ ...away, sets: 1 }, [taken])).toEqual({ comments: [], earlier: [], sets: 1 });
    expect(stillAway({ ...away, unknown: true }, [taken])).not.toBeNull();
  });
  it('are said in words', () => {
    const a = { comments: ['a', 'b'], earlier: ['c'], sets: 0 };
    expect(awayText(a)).toBe('The saved file has 2 comments and 1 earlier text of comments that the reload could not bring back');
    expect(awayText({ ...a, sets: 2 })).toContain('has 2 comments, 1 earlier text of comments and 2 other label sets that');
    expect(awayText({ ...a, unknown: true })).toMatch(/, and may have more$/);
    expect(awayText({ comments: [], earlier: [], sets: 0, unknown: true })).toMatch(/could not bring back all comments/);
  });
});
