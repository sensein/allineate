// What a Neuroglancer page does with its URL hash before Neuroglancer sees it (issues #69, #120). A hash is a link: anybody can
// write one, and Neuroglancer restores it at once, unchecked, or fetches the address in it. So the first script of ng/index.html
// (ng-early.ts) keeps it for the hook (packages/app/site/ng-hook.js), which checks the state like a link in the app page and restores what may load:
// - the hash the page was opened with, when no app page checked it first: kept, and taken out of the address bar, where
//   Neuroglancer reads it as it starts;
// - every later change: a page that opened ours (window.open) or shows it in a frame may set one at any time, also while
//   Neuroglancer's scripts are still loading.
// When the gate cannot do this, Neuroglancer must not start.

/** Kept hashes, for the hook (`window.__hwHashGate`). */
export interface HashGate {
  /** the hash the page was opened with, when nobody has checked it; null: there is none, or the app page has checked it */
  opened: string | null;
  /** the only hash Neuroglancer may read as it starts: the one the app page has checked, else '' (page-token.ts keeps it up to date) */
  passed: string;
  /** Neuroglancer writes no address yet: it shows nothing, or less than the page was opened with, and a page that loads again at that moment
   *  would open that. The hook ends it once Neuroglancer has the view (issue #568) */
  starts: boolean;
  /** the latest changed hash that the hook has not taken yet */
  hash: string | null;
  /** the hook's handler for changed hashes, once it has started */
  onHash: ((hash: string) => void) | null;
}

/** The parts of a window the gate uses. */
export interface GateWindow {
  location: { href: string; hash: string; search: string; origin: string };
  history: { state: unknown; replaceState(state: unknown, unused: string, url: string): void };
  parent: unknown;
  frameElement?: unknown;
  addEventListener(type: 'hashchange', listener: (e: Event) => void, capture: boolean): void;
  viewer?: unknown;
  __hwHashGate?: HashGate;
  __hwOpenedAt?: string;
}

/**
 * An address without its hash, in full: of an address whose path begins with two slashes, the path alone would be read as the
 * name of another host.
 */
export const withoutHash = (href: string): string => href.replace(/#.*$/s, '');
const hashIn = (href: string): string => /#.+$/s.exec(href)?.[0] ?? '';

/**
 * The plain form of an address: without empty path parts and encoded slashes. A server may give the page at such an address too,
 * but the scripts one directory up (the hook, which checks the link) are then looked for in a place where there is nothing.
 */
export function resolvedAddress(href: string): string {
  const u = new URL(href);
  const path = u.pathname.replace(/%2f/gi, '/').replace(/\/{2,}/g, '/');
  if (path !== u.pathname) u.pathname = path; // resolves the "." and ".." that an encoded slash had hidden
  return u.href;
}

/** Is this the frame of an app page of this site (packages/app/site/shell.js)? A page of another site is not one, whatever it has under that name. */
export function openedByShell(w: Pick<GateWindow, 'location' | 'parent'>): boolean {
  if (!new URLSearchParams(w.location.search).has('embedded') || w.parent === w) return false;
  try {
    const parent = w.parent as { __shell?: unknown; location: { origin: string } };
    return parent.location.origin === w.location.origin && !!parent.__shell;
  } catch {
    return false; // framed by another origin
  }
}

/**
 * Has the app page checked this frame's hash? It has when it gave the frame that hash itself, or when the hook wrote it for its
 * own reload (`hwChecked`). A page around the app page can send the frame to another address; the frame element keeps the first.
 */
function checkedByShell(w: GateWindow): boolean {
  if (!openedByShell(w)) return false;
  const { hash } = w.location;
  const src = (w.frameElement as { src?: unknown } | null | undefined)?.src;
  return (w.history.state as { hwChecked?: unknown } | null)?.hwChecked === hash || (typeof src === 'string' && hashIn(src) === hash);
}

/** Put `hash` into the address bar for the one there. Throws when that one stays: a browser may ignore a change without an error. */
function showHash(w: GateWindow, hash: string, state: unknown): void {
  w.history.replaceState(state, '', withoutHash(w.location.href) + hash);
  if (w.location.hash !== hash) throw new Error('the link could not be taken out of the address bar');
}

/**
 * Keep the hash from Neuroglancer. Listeners on a window run in the order they were added, so this must run before Neuroglancer's
 * scripts. The kept opening hash also stays in the history entry until Neuroglancer writes its own state there: a reload while
 * the page is still starting finds it again. An error here goes to `failed`, which must stop the page, and is thrown again.
 */
export function installHashGate(w: GateWindow, failed: (e: unknown) => void): HashGate {
  const gate: HashGate = { opened: null, passed: '', starts: false, hash: null, onHash: null };
  const orFail = (step: () => void) => {
    try {
      step();
    } catch (e) {
      failed(e);
      throw e;
    }
  };
  orFail(() => {
    w.__hwHashGate = gate;
    const { history } = w;
    const write = history.replaceState;
    history.replaceState = function (state, unused, url) {
      // Neuroglancer names only the hash, and the scripts of this site the whole address
      const own = String(url).startsWith('#');
      if (own && gate.starts) return;
      // a reload that was asked for right before this goes to the address as it was then, still without a view: it finds the view here
      const was = history.state as { hwOpened?: unknown } | null;
      write.call(this, own && url.length > 1 && was?.hwOpened !== undefined ? { hwOpened: url } : state, unused, url);
    };
    w.addEventListener(
      'hashchange',
      (e) => {
        e.stopImmediatePropagation();
        // the hash the event names, not the one in the address bar: Neuroglancer writes its own state there several times a second,
        // and when it did so between the change and the event, the changed link was lost
        const { newURL } = e as HashChangeEvent;
        gate.hash = newURL ? new URL(newURL).hash : w.location.hash;
        gate.onHash?.(gate.hash);
      },
      true,
    );
    // Neuroglancer sets window.viewer and reads the address right after, in the same step (its src/ui/default_viewer_setup.ts): the
    // last moment to take out a hash that came while its scripts were loading. An error here stops Neuroglancer before it reads.
    Object.defineProperty(w, 'viewer', {
      configurable: true,
      enumerable: true,
      get: () => undefined,
      set: (viewer: unknown) => {
        orFail(() => {
          const { hash } = w.location;
          if (hash === gate.passed) return;
          showHash(w, gate.passed, w.history.state);
          gate.hash = hash;
        });
        Object.defineProperty(w, 'viewer', { configurable: true, enumerable: true, writable: true, value: viewer });
      },
    });
    const kept = (w.history.state as { hwOpened?: unknown } | null)?.hwOpened;
    const hash = w.location.hash.length > 1 ? w.location.hash : typeof kept === 'string' ? kept : '';
    if (!hash) return;
    gate.starts = true;
    if (checkedByShell(w)) {
      gate.passed = w.location.hash;
      return;
    }
    gate.opened = hash;
    w.__hwOpenedAt = withoutHash(w.location.href) + hash; // the first visit reloads at this address (ng-hook.js)
    showHash(w, '', { hwOpened: hash });
  });
  return gate;
}
