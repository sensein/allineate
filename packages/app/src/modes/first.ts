// The layout the app page starts in (issue #367). demo/start.js draws it before the first paint, from the address and what this
// browser keeps, and the modes code starts in the same one: on the way in, the page shows no other mode and not the old sidebar.
// Pure but for `drawFirst`; light, as start.js is a script in the head.
import { hashValue, readLinkedView } from '../../../core/src/shared-view.js';
import { LIST_KEY, PANE_KEY, parseListWidth, parsePane, type ListWidth } from './pane.js';
import { decodeModes, type ModeName } from './state.js';

/** the review set this tab has open (structures/panel.ts) */
export const OPEN_KEY = 'hw-review-set';
/** this tab was opened with a review link */
export const GUEST_KEY = 'hw-review-guest';

type Store = Pick<Storage, 'getItem'> | null;
const read = (s: Store, key: string): string | null => {
  try {
    return s?.getItem(key) ?? null;
  } catch {
    return null; // private mode
  }
};
const storage = (name: 'localStorage' | 'sessionStorage'): Store => {
  try {
    return globalThis[name];
  } catch {
    return null; // storage that is turned off
  }
};

export interface ReviewAsked {
  /** ?review=<id>: a set on this site */
  named: string | null;
  /** #r=<word>: a set in the link */
  word: string | null;
  /** the set this tab had open */
  again: string | null;
  /** the page shows the review alone (#288) */
  guest: boolean;
  /** a set opens, and the page starts in Review */
  pending: boolean;
}

/** what the address asks of the review set (#288): one it names, one in the link, or the one this tab had open */
export function reviewAsked(search: string, hash: string, session: Store = storage('sessionStorage')): ReviewAsked {
  const named = /^[a-z0-9-]{1,60}$/.exec(new URLSearchParams(search).get('review') ?? '')?.[0] ?? null;
  const word = /(?:^#|&)r=([A-Za-z0-9_-]+)/.exec(hash)?.[1] ?? null;
  const again = read(session, OPEN_KEY);
  const guest = !!(named || word) || (!!again && !!read(session, GUEST_KEY));
  const other = /(^|[#&])(s|id)=/.test(hash) || /[?&](sample|data)=/.test(search);
  return { named, word, again, guest, pending: !!(named || word || (again && !other)) };
}

export interface FirstLayout {
  mode: ModeName;
  /** Explore: a view, or the list */
  explore: 'view' | 'browse';
  /** Explore's left panel */
  list: ListWidth;
  review: 'set' | 'queue';
  guest: boolean;
  /** Workbench's Python pane */
  py: 'open' | 'closed';
}

/** the layout an address opens in, with what this browser keeps (the list's width, the Python pane, the review set of this tab) */
export function firstLayout(
  search: string,
  hash: string,
  local: Store = storage('localStorage'),
  session: Store = storage('sessionStorage'),
): FirstLayout {
  // the link as the shell reads it (#356): what cannot be read is left out, and the shell says so
  const s = hashValue(hash, 's');
  const { mode, explore } = decodeModes(s ? readLinkedView(s).view?.ui : null, search).session;
  const review = reviewAsked(search, hash, session);
  // a link says how the list stands: beside a view as thumbnails when it is filtered, else as the full list. The person's own width stays kept.
  const viewLink = /(^|[#&])s=/.test(hash);
  const said = viewLink ? Object.keys(explore.filter).length > 0 : new URLSearchParams(search).has('explore');
  return {
    mode: review.pending ? 'review' : mode,
    explore: viewLink || /[?&](sample|id|data)=/.test(search) ? 'view' : 'browse',
    list: said ? (viewLink ? 'thumbs' : 'list') : parseListWidth(read(local, LIST_KEY)),
    review: review.pending ? 'set' : 'queue',
    guest: review.guest,
    py: parsePane(read(local, PANE_KEY)).open ? 'open' : 'closed',
  };
}

/** plain Explore: where the app opens when the layout cannot be worked out */
export const PLAIN: FirstLayout = { mode: 'explore', explore: 'browse', list: 'list', review: 'queue', guest: false, py: 'open' };

/** firstLayout, or plain Explore if anything in it fails: the layout never keeps the app from loading (the shell says what is wrong with the link) */
export function safeLayout(search: string, hash: string): FirstLayout {
  try {
    return firstLayout(search, hash);
  } catch {
    return { ...PLAIN };
  }
}

/**
 * The styles of the modes, in the page's `<link id="hw-css">` (demo/index.html): it has no address on the front page, which loads
 * nothing of the app. Given one while the head is read, the page is not drawn before they are there: for `wait` ms at most. A
 * server that does not answer then leaves the page without them (the modes code asks for them again), and the page goes on (#426).
 */
export function modesCss(wait = 3000): Promise<void> {
  const link = document.getElementById('hw-css');
  if (!(link instanceof HTMLLinkElement) || link.sheet) return Promise.resolve();
  return new Promise((done) => {
    link.addEventListener('load', () => done(), { once: true });
    link.addEventListener('error', () => done(), { once: true });
    setTimeout(() => {
      if (!link.sheet) link.remove(); // a link that is still loading keeps the page from being drawn
      done();
    }, wait);
    link.href = 'modes.css';
  });
}

/** lay the page out in it: demo/modes.css draws each mode from these, before the modes code is there */
export function drawFirst(body: HTMLElement, l: FirstLayout): void {
  body.classList.add('hw-modes');
  Object.assign(body.dataset, { hwMode: l.mode, hwExplore: l.explore, hwList: l.list, hwReview: l.review, hwPy: l.py });
  if (l.guest) body.dataset.hwGuest = '1';
}
