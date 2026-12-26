import { describe, expect, it } from 'vitest';
import { AGAIN_KEY, keepStart, readStart, withMode, withoutDrawn } from '../src/again.js';
import { firstLayout } from '../src/modes/first.js';

const store = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
};
const at = { href: 'https://x.org/?app=explore', search: '?app=explore', hash: '' };
const kept = { search: '', hash: '#s=%7B%7D', again: { explore: 'browse' as const, corrected: true, aligned: false } };

describe('what a page starts from (#483)', () => {
  it('a reload of the same address: what was on screen, as often as it is reloaded', () => {
    const s = store();
    expect(keepStart(kept, at, s)).toBe(true);
    expect(readStart(at, true, s)).toEqual(kept);
    expect(readStart(at, true, s)).toEqual(kept);
  });
  it('any other way in: the address, and the view is forgotten', () => {
    for (const [place, reload] of [
      [at, false],
      [{ ...at, href: 'https://x.org/?app=review', search: '?app=review' }, true],
    ] as const) {
      const s = store();
      keepStart(kept, at, s);
      expect(readStart(place, reload, s)).toEqual({ search: place.search, hash: place.hash });
      expect(s.getItem(AGAIN_KEY)).toBeNull();
    }
  });
  it('what cannot be read is the address', () => {
    for (const text of [
      '',
      'null',
      '3',
      '{',
      '{"href":"https://x.org/?app=explore"}',
      JSON.stringify({ href: at.href, search: 1, hash: [] }),
    ]) {
      const s = store();
      s.setItem(AGAIN_KEY, text);
      expect(readStart(at, true, s)).toEqual({ search: at.search, hash: at.hash });
    }
    expect(readStart(at, true, null)).toEqual({ search: at.search, hash: at.hash });
  });
  it('no room: nothing old stays, and the page hears it', () => {
    const s = store();
    keepStart(kept, at, s);
    const full = {
      ...s,
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(keepStart(kept, at, full)).toBe(false);
    expect(s.getItem(AGAIN_KEY)).toBeNull();
  });
});

it('the mode goes into an address, the rest stays as written', () => {
  expect(withMode('?app=explore&data=000108/a+b%20c', 'annotate')).toBe('?app=annotate&data=000108/a+b%20c');
  expect(withMode('', 'review')).toBe('?app=review');
  expect(withMode('?application=1&app', 'review')).toBe('?app=review&application=1');
});

it('shapes that no file holds are left out, the others stay', () => {
  const l = [{ type: 'image' }, { type: 'annotation', annotations: [{ id: 'trace-a' }, { id: 'b' }, null] }];
  expect(withoutDrawn(l, new Set(['trace-a']))).toEqual([{ type: 'image' }, { type: 'annotation', annotations: [{ id: 'b' }, null] }]);
});

it('after a reload the list of Explore stands as the person left it', () => {
  const hash = '#s=' + encodeURIComponent(JSON.stringify({ v: 1, ui: { app: 'explore' } }));
  expect(firstLayout('', hash, null, null).explore).toBe('view');
  expect(firstLayout('', hash, null, null, 'browse').explore).toBe('browse');
});
