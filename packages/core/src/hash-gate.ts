// What a Neuroglancer page does with its URL hash before Neuroglancer sees it (issues #69, #120). A hash is a link: anybody can
// write one, and Neuroglancer restores it at once, unchecked, or fetches the address in it. So the first script of ng/index.html
// (ng-early.ts) keeps it for the hook (demo/ng-hook.js), which checks the state like a link in the app page and restores what may load:
// - the hash the page was opened with, when no app page checked it first: kept, and taken out of the address bar, where
//   Neuroglancer reads it as it starts;
// - every later change: a page that opened ours (window.open) may set one at any time.

/** Kept hashes, for the hook (`window.__hwHashGate`). */
export interface HashGate {
  /** the hash the page was opened with, when nobody has checked it; null: there is none, or the app page has checked it */
  opened: string | null;
  /** the latest changed hash that the hook has not taken yet */
  hash: string | null;
  /** the hook's handler for changed hashes, once it has started */
  onHash: ((hash: string) => void) | null;
}

/** The parts of a window the gate uses. */
export interface GateWindow {
  location: { href: string; hash: string; pathname: string; search: string };
  history: { state: unknown; replaceState(state: unknown, unused: string, url: string): void };
  parent: unknown;
  addEventListener(type: 'hashchange', listener: (e: Event) => void, capture: boolean): void;
  __hwHashGate?: HashGate;
  __hwOpenedAt?: string;
}

/** Is this the frame of an app page (demo/shell.js), which checks a link before it makes the frame? A page of another site is not one. */
export function openedByShell(w: { location: { search: string }; parent: unknown }): boolean {
  if (!new URLSearchParams(w.location.search).has('embedded') || w.parent === w) return false;
  try {
    return !!(w.parent as { __shell?: unknown }).__shell;
  } catch {
    return false; // framed by another origin
  }
}

/**
 * Keep the hash from Neuroglancer. Listeners on a window run in the order they were added, so this must run before Neuroglancer's
 * scripts. The kept opening hash also stays in the history entry until Neuroglancer writes its own state there: a reload while
 * the page is still starting finds it again.
 */
export function installHashGate(w: GateWindow): HashGate {
  const gate: HashGate = { opened: null, hash: null, onHash: null };
  w.__hwHashGate = gate;
  const kept = (w.history.state as { hwOpened?: unknown } | null)?.hwOpened;
  const hash = w.location.hash.length > 1 ? w.location.hash : typeof kept === 'string' ? kept : '';
  if (hash && !openedByShell(w)) {
    gate.opened = hash;
    w.__hwOpenedAt = w.location.href.replace(/#.*$/s, '') + hash; // the first visit reloads at this address (ng-hook.js)
    w.history.replaceState({ hwOpened: hash }, '', w.location.pathname + w.location.search);
  }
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
  return gate;
}
