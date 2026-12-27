// How the app page gives a view to its frame of Neuroglancer (issue #366). The browser side: demo/test/link_restore_test.mjs.
import { describe, expect, it } from 'vitest';
import { FRAME_HASH, frameHash, openFrame, skipLongAddresses, takeView, type ViewFrame } from '../src/index.js';

const PAGE = 'ng/index.html?embedded=1';
const view = (n: number) => JSON.stringify({ title: 'x'.repeat(n) });
const frame = (): ViewFrame => ({ src: '' });

describe('a view for the frame', () => {
  it('goes into its address, and nothing is left on the element', () => {
    const f = frame();
    openFrame(f, PAGE, view(3));
    expect(f).toEqual({ src: `${PAGE}#!${encodeURIComponent(view(3))}` });
    expect(takeView(f)).toBeNull();
  });
  it('goes onto the element when it is too long for an address, and is taken once', () => {
    const f = frame();
    openFrame(f, PAGE, view(FRAME_HASH));
    expect(f).toEqual({ src: PAGE, hwView: view(FRAME_HASH) });
    expect(takeView(f)).toBe(view(FRAME_HASH));
    expect(takeView(f)).toBeNull();
    expect(f).toEqual({ src: PAGE });
  });
  it('counts the characters of the address, not of the text', () => {
    const rest = `#!${encodeURIComponent(view(0))}`.length;
    expect(frameHash(view(FRAME_HASH - rest))).toHaveLength(FRAME_HASH);
    expect(frameHash(view(FRAME_HASH - rest + 1))).toBeNull();
    expect(frameHash(JSON.stringify({ title: '"'.repeat(FRAME_HASH / 6) }))).toBeNull(); // six characters each: %5C%22
  });
  it('takes only a text', () => {
    for (const f of [null, undefined, {}, { hwView: { layers: [] } }]) expect(takeView(f)).toBeNull();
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
});
