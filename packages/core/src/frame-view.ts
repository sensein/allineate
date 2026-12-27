// How a view gets from the app page into its frame of Neuroglancer (ng/index.html; issue #366): in the frame's address, where Neuroglancer
// reads it as it starts. But browsers load no very long address, and then show an empty frame without a word: Chromium none over 2,097,152
// characters, Firefox none over 1,048,576, and Firefox writes none either. Such a view goes onto the frame element, and the hook
// (demo/ng-hook.js) takes it from there. The app page has checked a view before it gives it, whichever way (sanitize.ts), and only a page of
// this site can put something onto that element. The address of the frame then has no hash, so the gate (hash-gate.ts) has nothing to keep;
// a hash that somebody else gives the frame is kept and checked as ever, and counts before a view on the element.

/** the longest hash, with room for the rest of the address and for what page-token.ts adds */
export const FRAME_HASH = 1_000_000;

/** the frame element, as far as it is used here */
export interface ViewFrame {
  src: string;
  /** a view that is too long for the address, as JSON */
  hwView?: string;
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

/** The view on the frame element, once: the element does not keep it. Null when it came in the address. */
export function takeView(frame: unknown): string | null {
  const f = frame as Partial<ViewFrame> | null;
  const text = f?.hwView;
  if (typeof text !== 'string') return null;
  delete f!.hwView;
  return text;
}

/**
 * An address that is too long for the browser is not written, and that is no error. Neuroglancer writes its address while the view changes,
 * also between two of its layers: the error stopped it there, and in Firefox a large view lost its other layers. The address keeps the last
 * view that it could hold; nothing reads it.
 */
export function skipLongAddresses(h: Pick<History, 'replaceState'>): void {
  const write = h.replaceState;
  h.replaceState = function (this: History, state: unknown, unused: string, url?: string | URL | null) {
    try {
      write.call(this, state, unused, url);
    } catch (e) {
      if (String(url ?? '').length <= FRAME_HASH) throw e;
    }
  };
}
