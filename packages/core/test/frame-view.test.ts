// How the app page gives a view to its frame of Neuroglancer (issue #366). The browser side: tests/browser/link_restore_test.mjs.
import { describe, expect, it } from 'vitest';
import { FRAME_HASH, frameHash, openFrame, skipLongAddresses, takeView, type ViewFrame } from '../src/index.js';

const PAGE = 'ng/index.html?embedded=1';
const view = (n: number) => JSON.stringify({ title: 'x'.repeat(n) });
const frame = (): ViewFrame => ({ src: '' });
const NONE = { given: null, again: null };

describe('a view for the frame', () => {
  it('goes into its address, and nothing is left on the element', () => {
    const f = frame();
    openFrame(f, PAGE, view(3));
    expect(f).toEqual({ src: `${PAGE}#!${encodeURIComponent(view(3))}` });
    expect(takeView(f, false)).toEqual(NONE);
  });
  it('goes onto the element when it is too long for an address, and is taken once', () => {
    const f = frame();
    openFrame(f, PAGE, view(FRAME_HASH));
    expect(f).toEqual({ src: PAGE, hwView: view(FRAME_HASH) });
    expect(takeView(f, false)).toEqual({ given: view(FRAME_HASH), again: null });
    expect(takeView(f, false)).toEqual(NONE);
    expect(f).toEqual({ src: PAGE });
  });
  it('counts the characters of the address, not of the text', () => {
    const rest = `#!${encodeURIComponent(view(0))}`.length;
    expect(frameHash(view(FRAME_HASH - rest))).toHaveLength(FRAME_HASH);
    expect(frameHash(view(FRAME_HASH - rest + 1))).toBeNull();
    expect(frameHash(JSON.stringify({ title: '"'.repeat(FRAME_HASH / 6) }))).toBeNull(); // six characters each: %5C%22
  });
  it('takes only a text', () => {
    for (const f of [null, undefined, {}, { hwView: { layers: [] }, hwAgain: 1 }]) expect(takeView(f, false)).toEqual(NONE);
  });
  it('that the page of the frame left there is not one that the app page has checked', () => {
    const f: ViewFrame = { src: PAGE, hwAgain: view(1) };
    expect(takeView(f, false)).toEqual({ given: null, again: view(1) });
    expect(f).toEqual({ src: PAGE });
    expect(takeView({ src: PAGE, hwView: view(2), hwAgain: view(1) }, false)).toEqual({ given: view(2), again: null });
  });
  it('does not count when the address holds one, and does not stay for later', () => {
    const f: ViewFrame = { src: PAGE, hwView: view(2), hwAgain: view(1) };
    expect(takeView(f, true)).toEqual(NONE);
    expect(f).toEqual({ src: PAGE });
  });
});

describe('an address that Neuroglancer writes', () => {
  const written: unknown[] = [];
  const history = {
    replaceState(state: unknown, _: string, url?: string | URL | null) {
      if (String(url).length > 1_048_576 || url === 'no') throw new Error('The operation is insecure.'); // as Firefox
      written.push([state, url]);
    },
  };
  skipLongAddresses(history);
  it('is left out when the browser refuses its length, without an error', () => {
    history.replaceState(null, '', '#!short');
    history.replaceState(null, '', `#!${'x'.repeat(1_100_000)}`);
    expect(written).toEqual([[null, '#!short']]);
  });
  it('that is refused for another reason is an error as ever', () => {
    expect(() => history.replaceState(null, '', 'no')).toThrow('insecure');
  });
  it("holds no view in the app page's frame when that is too long, so that a reload finds neither an old one nor too much", () => {
    const urls: unknown[] = [];
    const h = { replaceState: (_s: unknown, _u: string, url?: string | URL | null) => void urls.push(url) };
    skipLongAddresses(h, PAGE);
    h.replaceState(null, '', '#!short');
    h.replaceState(null, '', `#!${'x'.repeat(FRAME_HASH)}`); // Chromium would write it, but not load it when it is over 2,097,152
    expect(urls).toEqual(['#!short', PAGE]);
  });
});
