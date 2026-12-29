// How a view gets from the app page into its frame of Neuroglancer (ng/index.html; issue #366): in the frame's address, where Neuroglancer
// reads it as it starts. But browsers load no very long address, and then show an empty frame without a word: Chromium none over 2,097,152
// characters, Firefox none over 1,048,576, and Firefox writes none either. Such a view goes onto the frame element, and the hook
// (packages/app/site/ng-hook.js) takes it from there. The app page has checked a view before it gives it, whichever way (sanitize.ts), and only a page of
// this site can put something onto that element. The address of the frame then has no hash, so the gate (hash-gate.ts) has nothing to keep;
// a hash that somebody else gives the frame is kept and checked as ever, and counts before a view on the element.
//
// A person can load the frame alone again ("Reload frame" in the browser's menu). A view that is not in the address then goes onto the element
// too as the page of the frame ends, and the next one checks it like a link, as it checks an address that has changed since the app page wrote it.

/** the longest hash, with room for the rest of the address and for what page-token.ts adds */
export const FRAME_HASH = 1_000_000;

/** the frame element, as far as it is used here */
export interface ViewFrame {
  src: string;
  /** a view that is too long for the address, as JSON, which the app page has checked */
  hwView?: string;
  /** what the frame showed when its page ended, as JSON, if its address does not hold it: to be checked like a link */
  hwAgain?: string;
}

/** The hash for a view, or null when it is too long for an address. */
export function frameHash(text: string): string | null {
  if (text.length > FRAME_HASH) return null;
  const hash = `#!${encodeURIComponent(text)}`;
  return hash.length > FRAME_HASH ? null : hash;
}

/** Open `page` in the frame with a view (JSON) that the app page has checked. */
export function openFrame(frame: ViewFrame, page: string, text: string): void {
  const hash = frameHash(text);
  if (hash === null) frame.hwView = text;
  frame.src = page + (hash ?? '');
}

/**
 * The view on the frame element, once: the element does not keep it. `given`: checked by the app page; `again`: to be checked. Both are null
 * when the address holds a view (`inAddress`): that one counts.
 */
export function takeView(frame: unknown, inAddress: boolean): { given: string | null; again: string | null } {
  const f = (frame ?? {}) as Partial<ViewFrame>;
  const { hwView, hwAgain } = f;
  delete f.hwView;
  delete f.hwAgain;
  const given = !inAddress && typeof hwView === 'string' ? hwView : null;
  return { given, again: !inAddress && given === null && typeof hwAgain === 'string' ? hwAgain : null };
}

/**
 * An address that is too long for the browser is not written, and that is no error. Neuroglancer writes its address while the view changes,
 * also between two of its layers: the error stopped it there, and in Firefox a large view lost its other layers. The address keeps the last
 * view that it could hold. In the app page's frame it holds none then (`page`: the frame's address without a hash), whatever the browser
 * would write: the frame may load again, and must not find a view from before, or an address that is too long to load.
 */
export function skipLongAddresses(h: Pick<History, 'replaceState'>, page: string | null = null): void {
  const write = h.replaceState;
  h.replaceState = function (this: History, state: unknown, unused: string, url?: string | URL | null) {
    const long = String(url ?? '').length > FRAME_HASH;
    try {
      write.call(this, state, unused, long && page !== null ? page : url);
    } catch (e) {
      if (!long) throw e;
    }
  };
}
