import { describe, expect, it } from 'vitest';
import { hashValue } from '../../core/src/shared-view.js';
import { AGAIN_KEY, drawnAsSaved, keepLost, keepStart, keptHash, notesAsSaved, otherAddress, readStart, withMode } from '../src/again.js';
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
    // the next page opens what the address says, and knows that there was more (#366)
    keepLost(at, s);
    expect(readStart(at, true, s)).toEqual({ search: at.search, hash: at.hash, lost: true });
    expect(readStart(at, false, s)).toEqual({ search: at.search, hash: at.hash });
    expect(readStart(at, true, s)).toEqual({ search: at.search, hash: at.hash });
    expect(() => keepLost(at, full)).not.toThrow();
  });
  it('a view is kept with little escaping, and read as it was (#366)', () => {
    const text = JSON.stringify({ a: '%25 & + # = ?', b: 'µm “x” \n\\', c: ['s=1&s=2', '#s=3', '&r=x&id=y'] });
    const hash = keptHash(text);
    expect(hashValue(hash, 's')).toBe(text);
    expect(hashValue(hash, 'id')).toBeNull();
    expect(hash.length).toBeLessThan(text.length + 40);
  });
});

it('the mode goes into an address, the rest stays as written', () => {
  expect(withMode('?app=explore&data=000108/a+b%20c', 'annotate')).toBe('?app=annotate&data=000108/a+b%20c');
  expect(withMode('', 'review')).toBe('?app=review');
  expect(withMode('?application=1&app', 'review')).toBe('?app=review&application=1');
});

it('shapes are as they were last saved, in their order, and the others stay', () => {
  const layer = (...annotations: unknown[]) => [
    { type: 'image' },
    { type: 'annotation', name: 'o', annotations },
    { type: 'annotation', name: 'p', annotations: [{ id: 'a' }] },
  ];
  const saved = [{ id: 'a', at: 1 }, { id: 'b' }]; // a was moved, b deleted, c drawn; the others are not shapes of this page
  const now = layer({ id: 'x' }, { id: 'a', at: 2 }, { id: 'c' }, { id: 'y' }, null);
  expect(drawnAsSaved(now, 'o', new Set(['a', 'b', 'c']), saved)).toEqual(layer({ id: 'x' }, ...saved, { id: 'y' }, null));
  expect(drawnAsSaved(layer(), 'o', new Set(['a', 'b']), saved)).toEqual(layer(...saved));
});

it("Neuroglancer's annotations, too, with a layer that is gone", () => {
  const saved = [
    { layer: { type: 'annotation', name: 'n', annotations: [] as unknown[] }, note: { id: 'a' } },
    { layer: { type: 'annotation', name: 'gone', annotations: [] as unknown[] }, note: { id: 'b' } },
  ];
  const drawn = (_: unknown, a: { id?: unknown } | null) => !!a && a.id !== 'py';
  expect(
    notesAsSaved(
      [
        { type: 'annotation', name: 'n', annotations: [{ id: 'py' }, { id: 'new' }] },
        { type: 'image', name: 'i', annotations: [] },
      ],
      saved,
      drawn,
    ),
  ).toEqual([
    { type: 'annotation', name: 'n', annotations: [{ id: 'py' }, { id: 'a' }] },
    { type: 'image', name: 'i', annotations: [] },
    { type: 'annotation', name: 'gone', annotations: [{ id: 'b' }] },
  ]);
});

it('another link typed into the tab is heard, and so is the way back', () => {
  let heard: (e: { newURL: string }) => void = () => {};
  const w = {
    location: { hash: '#a', href: 'https://x.org/#a' },
    addEventListener: (_: string, f: typeof heard) => (heard = f),
  } as unknown as Window;
  const other = otherAddress('#a', w);
  expect(other()).toBe(false);
  heard({ newURL: 'https://x.org/#b' });
  expect(other()).toBe(true);
  heard({ newURL: 'https://x.org/#a' });
  expect(other()).toBe(false);
  expect(otherAddress('#0', w)()).toBe(true); // it came before the page listened
});

it('after a reload the list of Explore stands as the person left it', () => {
  const hash = '#s=' + encodeURIComponent(JSON.stringify({ v: 1, ui: { app: 'explore' } }));
  expect(firstLayout('', hash, null, null).explore).toBe('view');
  expect(firstLayout('', hash, null, null, 'browse').explore).toBe('browse');
});
