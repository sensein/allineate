// Which open page has which unsaved work (issues #492, #575): what a tab notes, and what the open pages tell each other. Small, as the first script
// of the page has it too (front/start.ts). The work itself: drafts.ts
export const TAB_KEY = 'hw-draft';
/** for all tabs: there is deleted work that is not removed yet */
export const DELETED_KEY = 'hw-drafts-deleted';
const CHANNEL = 'allineate-drafts';
const ASK = 'who is open?';

/** an open page: the entry that it writes, and the one of its tab from before a reload, until it has looked at that */
export interface Page {
  page: string;
  has: string;
  wants: string | null;
}
export interface Alive {
  /** this page is open from now on, and says so at once. `heard`: what other pages say of themselves. Returns how to end it */
  hold(me: () => Page, heard?: (p: Page) => void): () => void;
  /** the other pages that are open now */
  others(me: string): Promise<Page[]>;
}
const pageOf = (data: unknown): Page | null => {
  const p = data as Partial<Page> | string | null;
  return p && typeof p === 'object' && typeof p.page === 'string' && typeof p.has === 'string'
    ? { page: p.page, has: p.has, wants: typeof p.wants === 'string' ? p.wants : null }
    : null;
};
/** Open pages answer each other. Not with Web Locks: those are one for all sites at this address, the previews too (front/nested-site.ts) */
export const openPages: Alive = {
  hold(me, heard) {
    const c = new BroadcastChannel(CHANNEL);
    c.onmessage = (e) => {
      if (e.data === ASK) return c.postMessage(me());
      const p = pageOf(e.data);
      if (p) heard?.(p);
    };
    c.postMessage(me()); // a page that was loading could not answer before
    return () => c.close();
  },
  async others(me) {
    const c = new BroadcastChannel(CHANNEL);
    const pages: Page[] = [];
    c.onmessage = (e) => {
      const p = pageOf(e.data);
      if (p && p.page !== me) pages.push(p);
    };
    c.postMessage(ASK);
    await new Promise((r) => setTimeout(r, 600));
    c.close();
    return pages;
  },
};
export type Session = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export const session = (): Session | null => {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
};
export const forAllTabs = (): Session | null => {
  try {
    return localStorage;
  } catch {
    return null;
  }
};

/** What the tab notes at once, before the entry is written: which entry has its unsaved work, and up to which change. A page that starts again
 *  compares the entry with it, so it knows whether everything is there. */
export interface Note {
  id: string;
  asset: string | null;
  n: number;
  /** the entry of another tab that this one takes the place of, until that is written */
  was?: string;
  /** a shape or a change was still being made: no entry has it */
  making?: boolean;
}
export function readNote(tab: Session | null): Note | null {
  try {
    const k = JSON.parse(tab?.getItem(TAB_KEY) ?? 'null') as Partial<Note> | null;
    if (!k || typeof k.id !== 'string' || typeof k.n !== 'number') return null;
    return {
      id: k.id,
      ...(typeof k.was === 'string' ? { was: k.was } : {}),
      asset: typeof k.asset === 'string' ? k.asset : null,
      n: k.n,
      making: k.making === true,
    };
  } catch {
    return null; // storage that is turned off, or a note of another form
  }
}
/** what the first script of a page said, until the app is there and goes on with it (Drafts) */
export interface FirstWord {
  page: string;
  end(): void;
}
/** The first script of the app (front/start.ts) says which work its tab has, long before the rest is loaded */
export function firstWord(w: { __hwOpen?: FirstWord } = window as never, tab = session(), alive: Alive = openPages): void {
  const k = readNote(tab);
  const page = crypto.randomUUID();
  if (k) w.__hwOpen = { page, end: alive.hold(() => ({ page, has: '', wants: k.id })) }; // has: none yet, as of two pages with one note only one gets it
}
