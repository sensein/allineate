import { describe, expect, it } from 'vitest';
import { Drafts, draftTime, type Draft } from '../src/drafts.js';

function browser() {
  const kept = new Map<string, Draft>();
  const tab = new Map<string, string>();
  const open = new Set<string>();
  const seen = { failed: 0, writes: 0, full: false };
  const page = (work: { now: string | null }, session = tab) =>
    new Drafts({
      take: () => (work.now === null ? null : { asset: 'a', name: 'A', count: 1, state: work.now }),
      mark: () => `${work.now}`,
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
      alive: { hold: (id) => void open.add(id), ids: async () => open },
      tab: { getItem: (k) => session.get(k) ?? null, setItem: (k, v) => void session.set(k, v) },
    });
  return { kept, tab, open, seen, page };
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
    b.open.delete(one.id);
    const again = b.page({ now: null });
    expect(again.before).toBe(one.id);
    expect((await again.find('a')).map((d) => d.id)).toEqual([one.id]);
    expect(await again.find('b')).toEqual([]);
    b.kept.set(one.id, { ...b.kept.get(one.id)!, v: 99 });
    expect(await again.find('a')).toEqual([]);
  });
  it('is known to this tab before the write ends: the page may go at once', () => {
    const b = browser();
    const p = b.page({ now: 'x' });
    void p.flush();
    return Promise.resolve().then(() => expect(b.page({ now: null }).before).toBe(p.id));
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
