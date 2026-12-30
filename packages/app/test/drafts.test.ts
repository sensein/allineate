import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { draftTime } from '../src/draft-time.js';
import { Drafts, type Done, type Draft } from '../src/drafts.js';
import { firstClaim, type FirstClaim, type Locks } from '../src/drafts-pages.js';

function browser() {
  const person = { first: false }; // the person changed something before the page looked
  const kept = new Map<string, Draft>();
  const done = new Map<string, Done>();
  const tab = new Map<string, string>();
  const all = new Map<string, string>(); // for all tabs
  // full: no room for work. locked: nothing can be written. refused: the browser says nothing about other pages
  const seen = { failed: 0, writes: 0, full: false, slow: 0, late: 0, locked: false, refused: false, unsure: 0 };
  /** the store has it, and says so later */
  const answer = async () => void (seen.late && (await new Promise((r) => setTimeout(r, seen.late))));
  const storage = (m: Map<string, string>) => ({
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  });
  /** the locks as a browser gives them: each to one page, and to the next that waits when that page goes */
  const queues = new Map<string, { of: object; res: (ok: boolean) => void }[]>();
  const leave = (which: (x: { of: object }, id: string) => boolean) => {
    for (const [id, q] of queues) {
      const [first] = q;
      const rest = q.filter((x) => !which(x, id));
      if (rest.length) queues.set(id, rest);
      else queues.delete(id);
      if (rest[0] !== first) rest[0]?.res(true);
    }
  };
  const locksOf = (of: object): Locks => ({
    claim: (id, now) => {
      let me: { of: object; res: (ok: boolean) => void } | null = null;
      const got = new Promise<boolean>((res) => {
        const q = queues.get(id) ?? [];
        if (seen.refused || (now && q.length)) return res(false);
        queues.set(id, [...q, (me = { of, res })]);
        if (!q.length) res(true);
      });
      return { got, at: Date.now(), end: () => leave((x) => x === me) };
    },
    others: async (has) => {
      const theirs = (q: { of: object }[]) => (has ? q.slice(0, 1) : q).some((x) => x.of !== of);
      return seen.refused ? null : [...queues].filter(([, q]) => theirs(q)).map(([id]) => id);
    },
  });
  const pages = new WeakMap<object, object>(); // the page of a Drafts, or of what its first script asked
  /** the first script of a page that is still loading */
  const starts = (session = tab) => {
    const w: { __hwClaim?: FirstClaim } = {};
    const of = {};
    firstClaim(w, storage(session), locksOf(of));
    if (w.__hwClaim) pages.set(w.__hwClaim, of);
    return w.__hwClaim;
  };
  const page = (work: { now: string | null; mark?: string; making?: boolean }, session = tab, first?: FirstClaim) => {
    const of = (first && pages.get(first)) ?? {};
    const p = new Drafts({
      first,
      touched: () => person.first,
      take: () => (work.now === null ? null : { asset: 'a', name: 'A', count: 1, state: work.now }),
      mark: () => work.mark ?? `${work.now}`,
      now: () => ({ asset: 'a', unsaved: work.now !== null, making: !!work.making }),
      failed: () => seen.failed++,
      wait: 1,
      store: {
        all: async () => [...kept.values()],
        done: async () => {
          for (const [k, d] of done)
            if (d.kept && Date.now() - d.at > Drafts.deletedFor) {
              kept.delete(k);
              done.set(k, { ...d, kept: false });
            }
          return [...done.values()];
        },
        put: async (d, was) => {
          seen.writes++;
          if (seen.slow) await new Promise((r) => setTimeout(r, seen.slow));
          if (seen.full) throw new DOMException('full', 'QuotaExceededError');
          if (was) {
            kept.delete(was.id);
            done.set(was.id, was);
          }
          kept.set(d.id, d);
          done.delete(d.id);
          await answer();
        },
        remove: async (d) => {
          if (seen.locked) throw new DOMException('no', 'UnknownError');
          done.set(d.id, d);
          kept.delete(d.id);
          await answer();
        },
        del: async (d) => {
          if (seen.full || seen.locked) throw new DOMException('full', 'QuotaExceededError');
          done.set(d.id, d);
        },
      },
      locks: locksOf(of),
      unsure: () => seen.unsure++,
      tab: storage(session),
      all: storage(all),
    });
    pages.set(p, of);
    return p;
  };
  /** the page goes, as with a reload */
  const goes = (d: object) => leave((x) => x.of === pages.get(d));
  return { person, kept, done, tab, all, queues, seen, page, starts, goes };
}

describe('unsaved work in the browser (#492)', () => {
  beforeEach(() => {
    Drafts.loading = 0;
    Drafts.handover = 20;
  });
  it('is written after a change, once for many, and goes when it is saved', async () => {
    const b = browser();
    const work = { now: null as string | null };
    const p = b.page(work);
    p.changed();
    await p.flush();
    expect(b.kept.size).toBe(0);
    for (const w of ['1', '2', '3']) {
      work.now = w;
      p.changed();
    }
    await new Promise((r) => setTimeout(r, 30));
    expect([...b.kept.values()].map((d) => d.state)).toEqual(['3']);
    await p.flush();
    expect(b.seen.writes).toBe(1);
    work.now = null;
    await p.flush();
    expect(b.kept.size).toBe(0);
  });
  it('is found after a reload, not by another image, and not while its page is open', async () => {
    const b = browser();
    const one = b.page({ now: 'x' });
    await one.flush();
    const other = b.page({ now: null }, new Map());
    expect([await other.find('a'), await other.waiting()]).toEqual([[], []]); // the first page is open
    b.goes(one);
    expect((await other.waiting()).map((d) => d.id)).toEqual([one.id]); // any image, and also while its page may still be loading
    const again = b.page({ now: null });
    expect(await again.own('a')).toMatchObject({ draft: { id: one.id }, whole: true, elsewhere: false });
    expect((await again.find('a')).map((d) => d.id)).toEqual([one.id]);
    expect(await again.find('b')).toEqual([]);
    b.kept.set(one.id, { ...b.kept.get(one.id)!, v: 99 });
    expect(await again.find('a')).toEqual([]);
  });
  it('is found under the name that the image had before it was stored anew (#242), when its places hold', async () => {
    const b = browser();
    const one = b.page({ now: 'x' });
    await one.flush();
    b.goes(one);
    const now = (holds: boolean) => {
      const p = b.page({ now: null });
      Object.assign((p as unknown as { d: object }).d, { same: (kept: string, at: string) => holds && kept === 'a' && at === 'new' });
      return p;
    };
    const yes = now(true);
    expect(await yes.own('new')).toMatchObject({ draft: { id: one.id }, whole: true });
    expect((await yes.find('new')).map((d) => d.id)).toEqual([one.id]);
    b.goes(yes);
    const no = now(false);
    expect([await no.own('new'), await no.find('new')]).toEqual([null, []]);
    expect((await no.waiting()).map((d) => d.asset)).toEqual(['a']); // the page says why it is not shown
  });
  it('is known to this tab before the write ends: the page may go at once', async () => {
    const b = browser();
    const p = b.page({ now: 'x' });
    void p.flush();
    expect(JSON.parse(b.tab.get('hw-draft')!)).toMatchObject({ id: p.id, asset: 'a', n: 1 });
    b.goes(p);
    b.kept.clear();
    expect(await b.page({ now: null }).own('a')).toEqual({ draft: null, whole: false, elsewhere: false });
  });
  it('is not written over before it was brought back, however often the page is loaded', async () => {
    const b = browser();
    const one = b.page({ now: 'all of it' });
    await one.flush();
    b.goes(one);
    for (let i = 0; i < 3; i++) {
      const p = b.page({ now: 'the smaller view' });
      p.changed();
      await p.flush();
      expect(p.settled).toBe(false);
      expect((await p.own('a'))!.draft!.state).toBe('all of it');
      b.goes(p);
    }
    const work = { now: 'the smaller view' };
    const last = b.page(work);
    const { draft } = (await last.own('a'))!;
    last.hold();
    work.now = 'all of it';
    last.adopt(draft!);
    await last.flush();
    expect(last.id).toBe(one.id);
    expect([...b.kept.values()].map((d) => d.state)).toEqual(['all of it']);
    work.now = 'and more';
    await last.flush();
    b.goes(last);
    expect(await b.page({ now: null }).own('a')).toMatchObject({ draft: { state: 'and more' }, whole: true });
  });
  it('stays when it could not be shown again, and the page goes on in a new entry (#568)', async () => {
    const b = browser();
    const work = { now: 'the shapes' as string | null };
    const p = b.page(work);
    const id = p.id;
    expect(await p.setAside()).toBe(true); // written first
    work.now = null; // the view without them
    p.changed();
    await p.flush();
    expect([...b.kept.values()].map((d) => [d.id, d.state])).toEqual([[id, 'the shapes']]);
    expect((await p.find('a')).map((d) => d.id)).toEqual([id]);
    work.now = 'new work';
    await p.flush();
    expect(b.kept.size).toBe(2);
    b.seen.full = true;
    const q = b.page({ now: 'too much' }, new Map());
    expect(await q.setAside()).toBe(false); // the browser has no room
  });
  it('is set aside whole while an earlier write is under way, and the page knows when the last one failed (#568)', async () => {
    for (const full of [false, true]) {
      const b = browser();
      const work = { now: 'one shape' as string | null };
      const p = b.page(work);
      const id = p.id;
      b.seen.slow = 30;
      void p.flush();
      await new Promise((r) => setTimeout(r, 5)); // the store has not answered yet
      work.now = 'two shapes';
      const aside = p.setAside();
      if (full) while (!b.kept.size) await new Promise((r) => setTimeout(r, 1));
      b.seen.full = full;
      expect(await aside).toBe(!full);
      expect([...b.kept.values()].map((d) => [d.id, d.state])).toEqual([[id, full ? 'one shape' : 'two shapes']]);
      work.now = null;
      await p.flush();
      expect(b.kept.size).toBe(1); // the new entry does not take the old one with it
    }
  });
  it('is set aside also when the store does not answer, and the page knows that it is not kept (#568)', async () => {
    const b = browser();
    const p = b.page({ now: 'one shape' });
    const id = p.id;
    b.seen.slow = 60_000;
    expect(await p.setAside(20)).toBe(false);
    expect(p.id).not.toBe(id);
  });
  it("counts no change when the viewer's page was loaded again and shows the same work, also while it is written (#568)", async () => {
    for (const written of [true, false]) {
      const b = browser();
      const work: { now: string | null; mark?: string } = { now: 'two shapes', mark: 'before' };
      const p = b.page(work);
      b.seen.slow = written ? 0 : 30;
      const first = p.flush();
      await (written ? first : new Promise((r) => setTimeout(r, 5))); // or the store has not answered yet
      work.mark = 'after';
      p.same();
      await p.flush();
      expect(b.seen.writes).toBe(1);
      b.goes(p);
      expect(await b.page({ now: null }).own('a')).toMatchObject({ draft: { state: 'two shapes', n: 1 }, whole: true });
      work.mark = 'a change';
      p.changed();
      b.goes(p);
      expect(await b.page({ now: null }).own('a')).toMatchObject({ whole: false }); // a real one counts
      await p.flush();
    }
  });
  it('is gone at once when it is saved, also after a write that took long', async () => {
    const b = browser();
    const work = { now: '1' as string | null };
    const p = b.page(work);
    b.seen.slow = 150;
    await p.flush();
    work.now = '2';
    p.changed(); // waits now: five times as long as the last write
    const from = Date.now();
    work.now = null;
    p.changed();
    while (b.kept.size && Date.now() - from < 3000) await new Promise((r) => setTimeout(r, 5));
    expect(b.kept.size).toBe(0);
    expect(Date.now() - from).toBeLessThan(500);
    expect(b.tab.size).toBe(0);
  });
  it('is written when the page goes, also when the store has not answered to the write before (#496)', async () => {
    const b = browser();
    const work = { now: '1' as string | null };
    const p = b.page(work);
    const states = () => [...b.kept.values()].map((d) => d.state);
    await p.flush();
    b.seen.late = 200;
    work.now = null; // saved
    p.changed();
    await new Promise((r) => setTimeout(r, 5));
    expect(states()).toEqual([]);
    work.now = '2'; // and one more change, right before a reload
    p.changed();
    void p.leave();
    await Promise.resolve();
    expect(states()).toEqual(['2']);
    // the page stayed: it is saved while that write has not answered, and the page goes again
    work.now = null;
    void p.leave();
    await Promise.resolve();
    expect(states()).toEqual([]);
    expect(b.tab.size).toBe(0);
    await p.flush();
    work.now = '3';
    await p.flush();
    expect(states()).toEqual(['3']);
    work.now = null;
    await p.flush();
    expect(states()).toEqual([]);
  });
  it('that came from another tab goes with the save, both entries at once, when the page goes', async () => {
    const b = browser();
    const one = b.page({ now: 'x' }, new Map());
    await one.flush();
    b.goes(one);
    const work = { now: 'x' as string | null };
    const p = b.page(work);
    p.settle();
    await p.flush();
    b.seen.late = 200;
    p.adopt(
      [...b.kept.values()].find((d) => d.id === one.id)!,
      true,
    );
    work.now = null;
    void p.leave();
    await Promise.resolve();
    expect([...b.kept.values()].map((d) => d.id)).not.toContain(one.id);
  });
  it('that was deleted, or brought back and saved in another tab, is not missing', async () => {
    const b = browser();
    const goes = async (now: string) => {
      const p = b.page({ now });
      p.settle();
      await p.flush();
      b.goes(p);
      return p.id;
    };
    // deleted in this tab, after it was asked about
    await goes('x');
    let p = b.page({ now: null });
    const { draft } = (await p.own('a'))!;
    p.settle();
    expect(b.tab.size).toBe(0);
    await p.remove(draft!);
    b.goes(p);
    expect(await b.page({ now: null }).own('a')).toBe(null);
    // brought back in another tab: into an entry of that one
    const id = await goes('y');
    const other = b.page({ now: 'y' }, new Map());
    const [d] = await other.find('a');
    other.hold();
    other.adopt(d!, true);
    await other.flush();
    expect(other.id).not.toBe(id);
    expect([...b.kept.keys()]).toEqual([other.id]);
    p = b.page({ now: null });
    expect(await p.own('a')).toBe(null);
    b.goes(p);
    // the same, but the last change of this tab was in no entry
    const k = JSON.parse(b.tab.get('hw-draft')!) as { n: number };
    b.tab.set('hw-draft', JSON.stringify({ ...k, n: k.n + 1 }));
    expect(await b.page({ now: null }).own('a')).toEqual({ draft: null, whole: false, elsewhere: false });
  });
  it('that moves here from another tab is found also when the page goes before that is written', async () => {
    const b = browser();
    const p = b.page({ now: 'y' }, new Map());
    await p.flush();
    b.goes(p);
    const q = b.page({ now: 'y' });
    const [d] = await q.find('a');
    b.seen.full = true;
    q.hold();
    q.adopt(d!, true);
    await q.flush();
    b.goes(q);
    expect(await b.page({ now: null }).own('a')).toMatchObject({ draft: { state: 'y' }, whole: true });
  });
  it('of a person who goes first is kept from then on, and the older one stays for later', async () => {
    const b = browser();
    const older = b.page({ now: 'older' });
    await older.flush();
    b.goes(older);
    // drawn while the page still looks for the older work, not saved, and a reload
    const work = { now: null as string | null };
    const starts = () => ((b.person.first = false), b.page(work));
    let p = starts();
    const looks = p.own('a');
    work.now = 'a link that is still drawn';
    p.changed();
    expect(p.settled).toBe(false); // nobody did anything
    work.now = 'newer';
    b.person.first = true;
    p.changed();
    expect(p.settled).toBe(true);
    await p.flush();
    expect(await looks).toMatchObject({ draft: { state: 'older' } }); // comes too late: the page does not take it
    b.goes(p);
    p = starts();
    expect(await p.own('a')).toMatchObject({ draft: { state: 'newer' }, whole: true });
    // now saved while it looks: the next start has nothing of its own, and still finds the older work
    b.person.first = true;
    p.changed();
    work.now = null;
    await p.flush();
    b.goes(p);
    p = starts();
    expect([p.settled, await p.own('a')]).toEqual([true, null]);
    expect((await p.find('a')).map((d) => d.state).sort()).toEqual(['newer', 'older']);
    // the page goes before it heard of the change
    b.tab.set('hw-draft', JSON.stringify({ id: 'x', asset: 'a', n: 1 }));
    p = starts();
    work.now = 'last';
    b.person.first = true;
    await p.leave();
    b.goes(p);
    expect(await starts().own('a')).toMatchObject({ draft: { state: 'last' }, whole: true });
  });
  it('is looked for also when the person went first: a change that was not written before the reload is missing', async () => {
    const b = browser();
    const work = { now: 'one' as string | null };
    const one = b.page(work);
    await one.flush();
    b.seen.full = true;
    work.now = 'two';
    await one.flush();
    b.goes(one);
    b.seen.full = false;
    work.now = 'newer';
    b.person.first = true;
    const p = b.page(work);
    p.changed();
    expect([p.settled, p.looked]).toEqual([true, false]);
    expect(await p.own('a')).toMatchObject({ draft: { state: 'one' }, whole: false });
    p.settle();
    expect(p.looked).toBe(true);
  });
  it('keeps what it noted of a shape that is being made when the page goes, as the browser stops that shape', async () => {
    const b = browser();
    const work: { now: string | null; making?: boolean } = { now: null, making: true };
    const p = b.page(work);
    p.changed();
    void p.leave();
    p.gone = true;
    work.making = false;
    p.changed();
    await p.flush();
    b.goes(p);
    expect(await b.page({ now: null }).own('a')).toMatchObject({ draft: null, whole: false, elsewhere: false });
    p.gone = false; // the browser shows this page again
    p.changed();
    expect(b.tab.size).toBe(0);
  });
  it('is known not to be in the browser after a write that failed, and the next try can work', async () => {
    const b = browser();
    const p = b.page({ now: 'x' });
    b.seen.full = true;
    await p.flush();
    expect([p.failing, b.kept.size]).toEqual([true, 0]);
    b.seen.full = false;
    await p.flush(); // nothing was changed since
    expect([p.failing, b.kept.size, b.seen.failed]).toEqual([false, 1, 1]);
  });
  it('is written also when the page goes before it looked: the store is opened with the page', () => {
    let opened = 0;
    const store = {
      open: async () => void opened++,
      all: async () => [],
      done: async () => [],
      put: async () => {},
      remove: async () => {},
      del: async () => {},
    };
    const now = () => ({ asset: null, unsaved: false, making: false });
    new Drafts({
      take: () => null,
      mark: () => '',
      now,
      failed: () => {},
      store,
      locks: { claim: () => ({ got: Promise.resolve(true), at: 0, end: () => {} }), others: async () => [] },
      tab: null,
    });
    expect(opened).toBe(1);
  });
  it('says when a change is not in it', async () => {
    const b = browser();
    const work = { now: '1' };
    const p = b.page(work);
    await p.flush();
    b.seen.full = true;
    work.now = '2';
    await p.flush();
    b.goes(p);
    expect(await b.page({ now: null }).own('a')).toMatchObject({ draft: { state: '1' }, whole: false });
  });
  it('of another image, or settled without it: it stays, and the page writes its own', async () => {
    const b = browser();
    const one = b.page({ now: 'x' });
    await one.flush();
    b.goes(one);
    const p = b.page({ now: 'y' });
    expect(await p.own('b')).toBe(null);
    p.settle();
    await p.flush();
    expect([...b.kept.values()].map((d) => d.state)).toEqual(['x', 'y']);
    expect((await p.find('a')).map((d) => d.state)).toEqual(['x']);
  });
  it('of two pages with the same note one goes on with it, and what an open page looks for is not offered', async () => {
    const b = browser();
    const one = b.page({ now: 'x' });
    await one.flush();
    const twin = b.page({ now: null }, new Map(b.tab));
    expect(await twin.own('a')).toMatchObject({ draft: null, elsewhere: true });
    b.goes(one);
    b.goes(twin);
    const again = b.page({ now: null });
    const copy = b.page({ now: null }, new Map(b.tab));
    const got = [await copy.own('a'), await again.own('a')];
    expect(got.map((o) => o!.elsewhere)).toEqual([true, false]);
    expect(await b.page({ now: null }, new Map()).find('a')).toEqual([]);
  });
  it('says once that there is no room, and does not stop trying', async () => {
    const b = browser();
    const work = { now: '1' };
    const p = b.page(work);
    b.seen.full = true;
    await p.flush();
    work.now = '2';
    await p.flush();
    expect(b.seen).toMatchObject({ failed: 1, writes: 2 });
    b.seen.full = false;
    work.now = '3';
    await p.flush();
    expect(b.kept.size).toBe(1);
  });
  it('says the time, and the day when it was another one', () => {
    const at = new Date(2026, 11, 26, 14, 32).getTime();
    expect(draftTime(at, new Date(2026, 11, 26, 20))).toBe('14:32');
    expect(draftTime(at, new Date(2026, 11, 27))).toBe('Dec 26, 14:32');
    expect(draftTime(at, new Date(2027, 0, 1))).toBe('Dec 26, 2026, 14:32');
  });
});

describe('work of a tab that is only still loading (#575)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1e12 });
    Drafts.loading = 30_000;
    Drafts.handover = 20;
  });
  afterEach(() => void vi.useRealTimers());
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
  /** two tabs, each with work. The page of the first one went a moment ago */
  const two = async () => {
    const b = browser();
    const mine = new Map<string, string>();
    const a = b.page({ now: 'of a' });
    const c = b.page({ now: 'of c' }, mine);
    await Promise.all([a.leave(), c.flush()]);
    b.goes(a);
    return { b, a, c, mine };
  };
  it('is offered to nobody for a while, and then it is', async () => {
    const { b, a, c } = await two();
    expect([await c.find('a'), await c.claim(b.kept.get(a.id)!)]).toEqual([[], 'open']);
    expect(c.waits).toEqual({ more: true, now: false });
    later(29_000);
    expect(c.waits.now).toBe(false);
    later(1000);
    expect(c.waits.now).toBe(true);
    const [d] = await c.find('a');
    expect([d!.id, await c.claim(d!)]).toEqual([a.id, 'ours']);
    expect(c.waits.more).toBe(false);
  });
  it('is offered to nobody either when all tabs start again after a long time', async () => {
    const { b, a, c, mine } = await two();
    b.goes(c);
    later(3600_000);
    const again = b.page({ now: null }, mine);
    await again.own('a');
    again.settle();
    expect(await again.find('a')).toMatchObject([{ id: c.id }]); // its own is there at once
    expect(again.waits.more).toBe(true);
    later(30_000);
    expect((await again.find('a')).map((d) => d.id).sort()).toEqual([a.id, c.id].sort());
    // a tab that had nothing does not wait
    expect(await b.page({ now: null }, new Map()).find('a')).toHaveLength(2);
  });
  it('is known from the first script on, and a question about it hears of it', async () => {
    const { b, a, c } = await two();
    later(30_000);
    const [d] = await c.find('a');
    let heard = 0;
    const end = c.watch(a.id, () => heard++);
    await new Promise((r) => setTimeout(r, 600));
    expect(heard).toBe(0);
    const first = b.starts();
    await new Promise((r) => setTimeout(r, 600));
    expect(heard).toBe(1);
    end();
    expect([await c.find('a'), await c.claim(d!)]).toEqual([[], 'open']);
    const again = b.page({ now: null }, b.tab, first); // the app goes on with it
    expect(await again.own('a')).toMatchObject({ draft: { state: 'of a' }, whole: true, elsewhere: false });
    expect(b.starts(new Map())).toBeUndefined(); // nothing to ask for
  });
  it('goes to one of two tabs with the same note, also when one of them is still loading', async () => {
    const b = browser();
    const a = b.page({ now: 'x' });
    await a.flush();
    b.goes(a);
    const first = b.starts();
    const got = [await b.page({ now: null }).own('a'), await b.page({ now: null }, b.tab, first).own('a')];
    expect(got.map((o) => o!.elsewhere)).toEqual([true, false]);
  });
  it('is of this tab also when the browser says so late, and a copy of the tab waits for it', async () => {
    const { b, a } = await two();
    const first = b.starts()!;
    const slow = first.claim.got.then((ok) => new Promise<boolean>((r) => setTimeout(() => r(ok), 100)));
    b.starts(new Map(b.tab)); // the copy
    const again = b.page({ now: null }, b.tab, Object.assign(first, { claim: { ...first.claim, got: slow } }));
    expect(await again.own('a')).toMatchObject({ draft: { id: a.id }, elsewhere: false });
  });
  it('of a tab that was duplicated is not of the copy: not while the first one loads again, and not once that is closed', async () => {
    const { b, a, c } = await two();
    b.goes(b.starts()!);
    const first = b.page({ now: 'of a' }); // the first tab, started again
    first.adopt((await first.own('a'))!.draft!);
    const copy = b.page({ now: null }, new Map(b.tab));
    expect(await copy.own('a')).toMatchObject({ draft: null, elsewhere: true });
    expect(
      b.queues.get(a.id),
      'the copy does not wait for it: it would get it before the first tab when that is loaded again',
    ).toHaveLength(1);
    copy.settle();
    later(60_000);
    await first.leave();
    b.goes(first);
    await new Promise((r) => setTimeout(r, 0));
    expect([...b.queues.keys()], 'the copy gave it back').toEqual([c.id, copy.id]);
    expect(await copy.find('a')).toEqual([]);
    expect(copy.waits.more).toBe(true);
    later(30_000);
    expect(await copy.find('a')).toMatchObject([{ id: a.id }]);
  });
  it('is asked about in two tabs: it goes to the first that takes it, and the other one hears that', async () => {
    for (const how of ['taken', 'deleted']) {
      const { b, a, c } = await two();
      later(30_000);
      const e = b.page({ now: null }, new Map());
      const [d] = await c.find('a');
      expect(await e.find('a')).toHaveLength(1);
      expect(await c.claim(d!)).toBe('ours');
      expect(await e.claim(d!)).toBe('open');
      if (how === 'deleted') expect(await c.remove(d!)).toBe(true);
      else {
        c.adopt(d!, true);
        await c.flush();
        c.release(d!.id);
      }
      expect(await e.claim(d!)).toBe('gone');
      expect(b.queues.has(a.id)).toBe(false);
    }
  });
  it('is out of the sight of every other tab once it was deleted, and its own one has it back for 10 minutes', async () => {
    for (const [ms, back] of [
      [9 * 60_000, true],
      [11 * 60_000, false],
    ] as const) {
      const { b, a, c } = await two();
      later(30_000);
      const [d] = await c.find('a');
      expect([await c.claim(d!), await c.remove(d!)]).toEqual(['ours', true]);
      expect(b.all.has('hw-drafts-deleted')).toBe(true);
      expect(await c.find('a')).toEqual([]);
      expect(await b.page({ now: null }, new Map()).find('a')).toEqual([]);
      later(ms);
      const work = { now: null as string | null };
      const again = b.page(work);
      await b.page({ now: null }, new Map()).find('a'); // any page removes what is over the time
      expect(b.kept.has(a.id)).toBe(back);
      const own = await again.own('a');
      expect(own).toMatchObject({ draft: back ? { id: a.id, state: 'of a' } : null, whole: back, deleted: true });
      if (!back) continue;
      work.now = 'of a';
      again.adopt(own!.draft!);
      await again.flush();
      expect([b.kept.has(a.id), b.done.has(a.id)]).toEqual([true, false]);
    }
  });
  it('goes at once when the person asks for that, but not when its own tab has it again', async () => {
    const { b, a, c } = await two();
    later(30_000);
    const [d] = await c.find('a');
    expect([await c.claim(d!), await c.remove(d!), await c.stillKept(d!), b.kept.has(a.id)]).toEqual(['ours', true, true, true]);
    expect(await c.waiting()).toEqual([]); // the start view does not name it
    const again = b.page({ now: 'of a' });
    again.adopt((await again.own('a'))!.draft!);
    await again.flush();
    expect([await c.removeNow(d!), b.kept.has(a.id)]).toEqual(['open', true]);
    const e = await two();
    later(30_000);
    const [f] = await e.c.find('a');
    expect([await e.c.claim(f!), await e.c.remove(f!), await e.c.removeNow(f!)]).toEqual(['ours', true, 'gone']);
    expect([e.b.kept.has(e.a.id), await e.c.stillKept(f!), await e.c.removeNow(f!)]).toEqual([false, false, 'gone']);
    expect(await e.b.page({ now: null }).own('a')).toMatchObject({ draft: null, deleted: true });
  });
  it('is not deleted when its tab has written more since, and is gone at once when it is of this tab', async () => {
    const { b, a, c } = await two();
    later(30_000);
    const [old] = await c.find('a');
    b.kept.set(a.id, { ...old!, at: Date.now(), state: 'more' });
    expect(await c.claim(old!)).toBe('gone');
    const again = b.page({ now: null });
    await again.own('a');
    again.settle();
    const d = b.kept.get(a.id)!;
    expect([await again.claim(d), await again.remove(d)]).toEqual(['ours', true]);
    expect([b.kept.has(a.id), b.done.get(a.id)?.kept]).toEqual([false, undefined]);
  });
  it('is deleted at once when there is no room to note more, and the page knows when it could not be deleted', async () => {
    const { b, a, c } = await two();
    later(30_000);
    const [d] = await c.find('a');
    b.seen.locked = true;
    expect([await c.claim(d!), await c.remove(d!), b.kept.has(a.id)]).toEqual(['ours', false, true]);
    b.seen.locked = false;
    b.seen.full = true;
    expect([await c.claim(d!), await c.remove(d!), b.kept.has(a.id)]).toEqual(['ours', true, false]);
    expect(await b.page({ now: null }).own('a')).toMatchObject({ draft: null, deleted: true });
  });
  it('is not offered when the browser does not say which pages are open, and that of the own tab comes back as a copy', async () => {
    const { b, a, c } = await two();
    later(30_000);
    b.seen.refused = true;
    expect([await c.find('a'), b.seen.unsure]).toEqual([[], 1]);
    const again = b.page({ now: 'of a' });
    const own = await again.own('a');
    expect(own).toMatchObject({ draft: { id: a.id }, elsewhere: false });
    again.adopt(own!.draft!);
    await again.flush();
    expect([b.kept.has(a.id), b.kept.has(again.id), again.id === a.id]).toEqual([true, true, false]);
  });
  it('is asked about also when the clock was set back, and the times of two tabs that go at once are both kept', async () => {
    const { b, a, c } = await two();
    await c.leave();
    b.goes(c);
    const e = b.page({ now: null }, new Map());
    expect([await e.find('a'), e.waits.more]).toEqual([[], true]);
    later(-3600_000);
    expect((await e.find('a')).map((d) => d.id).sort()).toEqual([a.id, c.id].sort());
    b.page({ now: null }, new Map());
    expect([...b.all.keys()], 'old times go').toEqual([]);
  });
});
