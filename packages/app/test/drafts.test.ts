import { describe, expect, it } from 'vitest';
import { Drafts, draftTime, type Draft, type Page } from '../src/drafts.js';

function browser() {
  const kept = new Map<string, Draft>();
  const tab = new Map<string, string>();
  const open = new Map<string, () => Page>();
  const seen = { failed: 0, writes: 0, full: false };
  const page = (work: { now: string | null }, session = tab) =>
    new Drafts({
      take: () => (work.now === null ? null : { asset: 'a', name: 'A', count: 1, state: work.now }),
      mark: () => `${work.now}`,
      now: () => ({ asset: 'a', unsaved: work.now !== null, making: false }),
      failed: () => seen.failed++,
      wait: 1,
      store: {
        all: async () => [...kept.values()],
        put: async (d) => {
          seen.writes++;
          if (seen.full) throw new DOMException('full', 'QuotaExceededError');
          kept.set(d.id, d);
        },
        remove: async (id) => kept.delete(id),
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
  return { kept, tab, open, seen, page, goes };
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
