import { describe, expect, it } from 'vitest';
import { Drafts, draftTime, type Done, type Draft, type Page } from '../src/drafts.js';

function browser() {
  const person = { first: false }; // the person changed something before the page looked
  const kept = new Map<string, Draft>();
  const done = new Map<string, Done>();
  const tab = new Map<string, string>();
  const open = new Map<string, () => Page>();
  const seen = { failed: 0, writes: 0, full: false, slow: 0, late: 0 };
  /** the store has it, and says so later */
  const answer = async () => void (seen.late && (await new Promise((r) => setTimeout(r, seen.late))));
  const page = (work: { now: string | null; mark?: string; making?: boolean }, session = tab) =>
    new Drafts({
      touched: () => person.first,
      take: () => (work.now === null ? null : { asset: 'a', name: 'A', count: 1, state: work.now }),
      mark: () => work.mark ?? `${work.now}`,
      now: () => ({ asset: 'a', unsaved: work.now !== null, making: !!work.making }),
      failed: () => seen.failed++,
      wait: 1,
      store: {
        all: async () => [...kept.values()],
        done: async () => [...done.values()],
        put: async (d, was) => {
          seen.writes++;
          if (seen.slow) await new Promise((r) => setTimeout(r, seen.slow));
          if (seen.full) throw new DOMException('full', 'QuotaExceededError');
          if (was) {
            kept.delete(was.id);
            done.set(was.id, was);
          }
          kept.set(d.id, d);
          await answer();
        },
        remove: async (d) => {
          done.set(d.id, d);
          kept.delete(d.id);
          await answer();
        },
      },
      alive: {
        hold: (me) => void open.set(me().page, me),
        others: async (me) => [...open.values()].map((f) => f()).filter((p) => p.page !== me),
      },
      tab: { getItem: (k) => session.get(k) ?? null, setItem: (k, v) => void session.set(k, v), removeItem: (k) => void session.delete(k) },
    });
  /** the page goes, as with a reload */
  const goes = (d: Drafts) => {
    for (const [k, f] of open) if (f().has === d.id) open.delete(k);
  };
  return { person, kept, tab, open, seen, page, goes };
}

describe('unsaved work in the browser (#492)', () => {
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
    expect(await other.find('a')).toEqual([]); // the first page is open
    b.goes(one);
    const again = b.page({ now: null });
    expect(await again.own('a')).toMatchObject({ draft: { id: one.id }, whole: true, elsewhere: false });
    expect((await again.find('a')).map((d) => d.id)).toEqual([one.id]);
    expect(await again.find('b')).toEqual([]);
    b.kept.set(one.id, { ...b.kept.get(one.id)!, v: 99 });
    expect(await again.find('a')).toEqual([]);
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
    };
    const now = () => ({ asset: null, unsaved: false, making: false });
    new Drafts({
      take: () => null,
      mark: () => '',
      now,
      failed: () => {},
      store,
      alive: { hold: () => {}, others: async () => [] },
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
    const again = b.page({ now: null });
    const got = [await twin.own('a'), await again.own('a')];
    expect(got.map((o) => o!.elsewhere).sort()).toEqual([false, true]);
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
