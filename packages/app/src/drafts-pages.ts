// Which unsaved work has an open page (issues #492, #575), and what a tab notes of its own. Small, as the first script of the page has it too
// (front/start.ts). The work itself: drafts.ts
export const TAB_KEY = 'hw-draft';
/** for all tabs: there is deleted work that is not removed yet */
export const DELETED_KEY = 'hw-drafts-deleted';

/** one work that a page asked for */
export interface Claim {
  /** true: this page has it now. false: another page has it (only when it was asked with `now`), or the browser refuses */
  got: Promise<boolean>;
  /** when it was asked for */
  at: number;
  /** gives it back, or asks no more */
  end(): void;
}
/** Each page has a Web Lock with the id of its work. The browser knows it also while that page is busy or asleep, and takes it back when the page
 *  goes, however that was. A tab that was duplicated does not get it. All sites at one address share the locks, the previews too, but ids are random */
export interface Locks {
  /** asks for the work, and waits for its turn. now: only if nobody has it */
  claim(id: string, now?: boolean): Claim;
  /** the work that other pages have or wait for; has: only what they have. null: the browser does not say */
  others(has?: boolean): Promise<string[] | null>;
}
const LOCK = 'allineate-draft/';
const own = new Set<string>(); // the locks of this page
export const webLocks: Locks = {
  claim(id, now = false) {
    const name = LOCK + id;
    const stop = new AbortController();
    let over = false;
    let free = () => stop.abort();
    const got = new Promise<boolean>((res) => {
      const held = (lock: Lock | null) => {
        const mine = !!lock && !over;
        if (mine) own.add(name);
        res(mine);
        return mine ? new Promise<void>((r) => (free = r)) : undefined;
      };
      const ask = async () => navigator.locks.request(name, now ? { ifAvailable: true } : { signal: stop.signal }, held);
      ask().catch(() => res(false));
    });
    const end = () => {
      over = true;
      own.delete(name);
      free();
    };
    return { got, at: Date.now(), end };
  },
  async others(has = false) {
    try {
      const { held = [], pending = [] } = await navigator.locks.query();
      const me = held.find((l) => own.has(l.name ?? ''))?.clientId;
      const names = [...held, ...(has ? [] : pending)].filter((l) => l.clientId !== me).map((l) => l.name ?? '');
      return names.filter((n) => n.startsWith(LOCK)).map((n) => n.slice(LOCK.length));
    } catch {
      return null;
    }
  },
};
export type Session = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type Shared = Session & Pick<Storage, 'key' | 'length'>;
export const session = (): Session | null => {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
};
export const forAllTabs = (): Shared | null => {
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
/** what the first script of a page asked for, until the app is there and goes on with it (Drafts) */
export interface FirstClaim {
  id: string;
  claim: Claim;
}
/** The first script of the app (front/start.ts) asks for the work of its tab, long before the rest is loaded */
export function firstClaim(w: { __hwClaim?: FirstClaim } = window as never, tab = session(), locks: Locks = webLocks): void {
  const k = readNote(tab);
  if (k) w.__hwClaim = { id: k.id, claim: locks.claim(k.id) };
}
