// The layout the app page starts in (issue #367). demo/start.js draws it before the first paint, from the address and what this
// browser keeps, and the modes code starts in the same one: on the way in, the page shows no other mode and not the old sidebar.
// Pure but for `drawFirst`; light, as start.js is a script in the head.
import { hashValue, readLinkedView } from '../../../core/src/shared-view.js';
import { showLoading } from './loading.js';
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

/** what names something to open in the address; the rest of it says how the page looks */
const NAMES = ['data', 'sample', 'sub', 'stain', 'channels', 'views', 'regions', 'review'];
/**
 * Nothing in the address names something to open: no view, sample, dandiset or review set, and no choice in Explore's list. The page then
 * loads no image, and shows what can be opened (start-panel.ts). A link that cannot be read is not empty: the shell says what is wrong with it.
 */
export function startsEmpty(search: string, hash: string, session: Store = storage('sessionStorage')): boolean {
  if (/(^|[#&])(s|id|r)=/.test(hash) || reviewAsked(search, hash, session).pending) return false;
  const q = new URLSearchParams(search);
  return !NAMES.some((k) => q.get(k)) && !Object.values(decodeModes(null, search).session.explore.filter).some(Boolean);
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
  /** false: no image opens as the page starts (nothing is named, or ?data= lists a dandiset), so the top bar has no state of even illumination (#426) */
  image?: false;
}

/**
 * The layout an address opens in, with what this browser keeps (the list's width, the Python pane, the review set of this tab).
 * `again`: after a reload (../again.ts), how Explore stood; the list then has the person's own width.
 */
export function firstLayout(
  search: string,
  hash: string,
  local: Store = storage('localStorage'),
  session: Store = storage('sessionStorage'),
  again?: 'view' | 'browse',
): FirstLayout {
  // the link as the shell reads it (#356): what cannot be read is left out, and the shell says so
  const s = hashValue(hash, 's');
  const ui: unknown = s ? readLinkedView(s, again ? Infinity : undefined).view?.ui : null;
  const { mode, explore } = decodeModes(ui, search).session;
  const review = reviewAsked(search, hash, session);
  // as the shell starts: a review set opens its images, then a link's image, then ?data= lists a dandiset without one
  const listed =
    !review.pending && !(ui && typeof ui === 'object' && (ui as { image?: unknown }).image) && !!new URLSearchParams(search).get('data');
  // a link says how the list stands: beside a view as thumbnails when it is filtered, else as the full list. The person's own width stays kept.
  const viewLink = /(^|[#&])s=/.test(hash);
  const said = again ? false : viewLink ? Object.keys(explore.filter).length > 0 : new URLSearchParams(search).has('explore');
  return {
    mode: review.pending ? 'review' : mode,
    explore: again ? again : viewLink || /[?&](sample|id|data)=/.test(search) ? 'view' : 'browse',
    list: said ? (viewLink ? 'thumbs' : 'list') : parseListWidth(read(local, LIST_KEY)),
    review: review.pending ? 'set' : 'queue',
    guest: review.guest,
    py: parsePane(read(local, PANE_KEY)).open ? 'open' : 'closed',
    ...(listed || startsEmpty(search, hash, session) ? { image: false as const } : {}),
  };
}

/** plain Explore: where the app opens when the layout cannot be worked out */
export const PLAIN: FirstLayout = {
  mode: 'explore',
  explore: 'browse',
  list: 'list',
  review: 'queue',
  guest: false,
  py: 'open',
  image: false,
};

/** firstLayout, or plain Explore if anything in it fails: the layout never keeps the app from loading (the shell says what is wrong with the link) */
export function safeLayout(search: string, hash: string, again?: 'view' | 'browse'): FirstLayout {
  try {
    return firstLayout(search, hash, undefined, undefined, again);
  } catch {
    return { ...PLAIN };
  }
}

/** how long the page waits for the styles of the modes before it says that a part of it did not load (#426) */
export const CSS_SLOW = 15000;
/** what the page says then; it needs no styles of the modes (demo/index.html) */
export const CSS_NOTE = 'A part of this page did not load. Check the connection, then try again.';

/**
 * The styles of the modes (demo/modes.css): one wait for the whole page (#426). start.js asks for them while the head is read, so
 * the app's page is not drawn before they are there; the front page asks when it shows the app (its own link has no address
 * until then); the modes code waits for the same file. Nothing of the app's page shows while they are waited for: demo/index.html
 * hides it while `data-hw-css` is "wait". When they take longer than `slow` ms, cannot be loaded, or what comes is not CSS, the
 * page says so with a button that loads it again. They are still waited for, and when they come the page goes on by itself. The
 * pages of one tab share the wait through the document: `data-hw-css` on <html> ("wait", "ok") and the event "hw-css" when they
 * are there.
 */
export function modesCss(slow = CSS_SLOW): Promise<void> {
  const root = document.documentElement;
  if (root.dataset.hwCss === 'ok') return Promise.resolve();
  const there = new Promise<void>((done) => document.addEventListener('hw-css', () => done(), { once: true }));
  if (root.dataset.hwCss) return there; // asked for already
  root.dataset.hwCss = 'wait';
  let link = document.getElementById('hw-css') as HTMLLinkElement | null;
  const blocking = !document.body; // asked for in the head: the page is not drawn, and its scripts do not run, before they are there
  const late = setTimeout(() => {
    say();
    if (blocking) ask(true);
  }, slow);
  ask(false);
  return there;

  function ask(again: boolean): void {
    if (again || !link) {
      // a new request; a link that keeps loading in the head would keep the page from being drawn, and from saying why
      link?.remove();
      link = Object.assign(document.createElement('link'), { rel: 'stylesheet', id: 'hw-css' });
      document.head.append(link);
    }
    const mine = link;
    mine.addEventListener(
      'load',
      () => {
        if (!mine.sheet?.cssRules.length) return failed(); // an answer that is not CSS (a page of a proxy, say) holds no rules
        clearTimeout(late);
        document.querySelector('#hw-css-note:not([data-script])')?.remove();
        root.dataset.hwCss = 'ok';
        document.dispatchEvent(new Event('hw-css'));
      },
      { once: true },
    );
    mine.addEventListener('error', failed, { once: true });
    function failed(): void {
      if (link !== mine) return;
      clearTimeout(late);
      say();
      setTimeout(() => ask(true), 5000); // the server may answer again
    }
    mine.href = 'modes.css';
  }
}

/**
 * The script of a page, shell.js or front.js. When it does not come, as without a network, the page says so, as it does for its styles.
 * `there`: has the page begun? What goes wrong after that is said there. `retry`: what "Try again" does.
 */
export async function ownScript<T>(script: Promise<T>, there: () => unknown, retry?: () => void): Promise<T> {
  try {
    return await script;
  } catch (e) {
    if (!there()) say(retry, true);
    throw e;
  }
}

/** say that a part of the page did not load, with a button that loads it again. `script`: not only its styles, so the note stays when these come */
function say(retry = () => location.reload(), script = false): void {
  if (script) document.getElementById('hw-css-note')?.remove();
  if (document.getElementById('hw-css-note')) return;
  const note = Object.assign(document.createElement('div'), { id: 'hw-css-note', role: 'alert' });
  if (script) note.dataset.script = '';
  const again = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Try again' });
  again.addEventListener('click', () => retry());
  note.append(Object.assign(document.createElement('p'), { textContent: CSS_NOTE }), again);
  (document.body ?? document.documentElement).append(note);
  again.focus(); // the one thing to do; on the front page, the button would be many Tabs away
}

/** lay the page out in it: demo/modes.css draws each mode from these, before the modes code is there; until then the page says what loads (#422) */
export function drawFirst(body: HTMLElement, l: FirstLayout): void {
  body.classList.add('hw-modes');
  Object.assign(body.dataset, { hwMode: l.mode, hwExplore: l.explore, hwList: l.list, hwReview: l.review, hwPy: l.py });
  if (l.guest) body.dataset.hwGuest = '1';
  if (l.image === false) body.dataset.hwImage = 'none';
  showLoading(l, () => void modesCss().then(() => say())); // once the styles are there: until then the page says something about them
}
