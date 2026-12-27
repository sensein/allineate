// Unsaved work on an image, kept in this browser while a person draws (issue #492): a reload, or a tablet that drops the page, then loses
// nothing. One entry for each open page, written shortly after each change, and gone once the work is saved or discarded. An entry of a page
// that is still open belongs to it (it answers when another page asks); any other one can be brought back.
export interface Draft<S = unknown> {
  id: string;
  /** the form of `state`: an entry of another form is not read */
  v: number;
  /** the image: its files */
  asset: string;
  /** the image, for the person */
  name: string;
  at: number;
  /** how many shapes were not saved */
  count: number;
  /** up to which change of the page it goes (Note) */
  n?: number;
  state: S;
}
export const DRAFT_FORM = 1;
const TAB_KEY = 'hw-draft';
const CHANNEL = 'allineate-drafts';
const ASK = 'who is open?';
const STORE = 'drafts';

/** where the entries are: IndexedDB in the page, a map in tests */
export interface DraftStore {
  all(): Promise<Draft[]>;
  put(d: Draft): Promise<unknown>;
  remove(id: string): Promise<unknown>;
}
// The store stays open: a page that goes has no time to open it, but a change that is given to an open one at that moment is still written
let opened: Promise<IDBDatabase> | null = null;
const open = (): Promise<IDBDatabase> =>
  (opened ??= new Promise<IDBDatabase>((res, rej) => {
    const r = indexedDB.open('allineate-drafts', 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => {
      const again = () => (opened = null);
      r.result.onversionchange = () => {
        r.result.close();
        again();
      };
      r.result.onclose = again;
      res(r.result);
    };
    r.onblocked = () => rej(new Error('the store is in use'));
    r.onerror = () => rej(r.error ?? new Error('IndexedDB'));
  }).catch((e: unknown) => {
    opened = null;
    throw e;
  }));
async function run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode);
    const r = f(t.objectStore(STORE));
    // when the transaction is through, not the request: a full disk is told only then
    t.oncomplete = () => res(r.result);
    t.onerror = t.onabort = () => rej(t.error ?? new Error('IndexedDB'));
    t.commit?.();
  });
}
export const browserDrafts: DraftStore = {
  all: () => run('readonly', (s) => s.getAll() as IDBRequest<Draft[]>),
  put: (d) => run('readwrite', (s) => s.put(d)),
  remove: (id) => run('readwrite', (s) => s.delete(id)),
};

/** an open page: the entry that it writes, and the one of its tab from before a reload, until it has looked at that */
export interface Page {
  page: string;
  has: string;
  wants: string | null;
}
export interface Alive {
  hold(me: () => Page): void;
  /** the other pages that are open now */
  others(me: string): Promise<Page[]>;
}
/** Open pages answer each other. Not with Web Locks: those are one for all sites at this address, the previews too (front/nested-site.ts) */
export const openPages: Alive = {
  hold(me) {
    const c = new BroadcastChannel(CHANNEL);
    c.onmessage = (e) => {
      if (e.data === ASK) c.postMessage(me());
    };
  },
  async others(me) {
    const c = new BroadcastChannel(CHANNEL);
    const pages: Page[] = [];
    c.onmessage = (e) => {
      const p = e.data as Partial<Page> | string | null;
      if (p && typeof p === 'object' && typeof p.page === 'string' && typeof p.has === 'string' && p.page !== me)
        pages.push({ page: p.page, has: p.has, wants: typeof p.wants === 'string' ? p.wants : null });
    };
    c.postMessage(ASK);
    await new Promise((r) => setTimeout(r, 600));
    c.close();
    return pages;
  },
};
type Session = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const session = (): Session | null => {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
};

/** What the tab notes at once, before the entry is written: which entry has its unsaved work, and up to which change. A page that starts again
 *  compares the entry with it, so it knows whether everything is there. */
interface Note {
  id: string;
  asset: string | null;
  n: number;
  /** a shape or a change was still being made: no entry has it */
  making?: boolean;
}
function readNote(tab: Session | null): Note | null {
  try {
    const k = JSON.parse(tab?.getItem(TAB_KEY) ?? 'null') as Partial<Note> | null;
    if (!k || typeof k.id !== 'string' || typeof k.n !== 'number') return null;
    return { id: k.id, asset: typeof k.asset === 'string' ? k.asset : null, n: k.n, making: k.making === true };
  } catch {
    return null; // storage that is turned off, or a note of another form
  }
}
/** the unsaved work of this tab from before a reload. draft: null when it cannot be had; whole: every change is in it;
 *  elsewhere: another open page has it (a tab that was duplicated) */
export interface Own {
  draft: Draft | null;
  whole: boolean;
  elsewhere: boolean;
}

export interface DraftsDeps {
  /** the work that is not saved now; null: there is none */
  take(): Omit<Draft, 'id' | 'v' | 'at' | 'n'> | null;
  /** changes whenever `take` would give something else */
  mark(): string;
  /** the image, and whether something on it is not saved, or is still being made. Quick: it is asked after every change */
  now(): { asset: string | null; unsaved: boolean; making: boolean };
  /** the browser does not keep it (no room, or no storage): said once */
  failed(): void;
  /** it was written */
  kept?(): void;
  store?: DraftStore;
  alive?: Alive;
  tab?: Session | null;
  wait?: number;
}
/** One rule holds for all that a tab keeps: it is replaced only after it was brought back. So a page writes no entry until it has looked at
 *  the one of its tab (`own`, then `adopt` or `settle`), and goes on in that same entry. */
export class Drafts {
  private readonly page = crypto.randomUUID();
  private entry: string = crypto.randomUUID();
  private before: Note | null;
  private held = false;
  private n = 0;
  private seen = '';
  private written = '';
  private has = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private work: Promise<void> = Promise.resolve();
  private wait: number;
  private told = false;
  private store: DraftStore;
  private alive: Alive;
  private tab: Session | null;

  constructor(private d: DraftsDeps) {
    this.store = d.store ?? browserDrafts;
    this.alive = d.alive ?? openPages;
    this.tab = d.tab === undefined ? session() : d.tab;
    this.wait = d.wait ?? 400;
    this.before = readNote(this.tab);
    this.alive.hold(() => ({ page: this.page, has: this.entry, wants: this.before?.id ?? null }));
  }
  /** the entry of this page */
  get id(): string {
    return this.entry;
  }
  /** this page has an entry now */
  get kept(): boolean {
    return this.has;
  }
  /** nothing of this tab waits to be brought back: this page may write */
  get settled(): boolean {
    return this.before === null && !this.held;
  }
  /** something happened: it is written a little later, and once for many changes in a row */
  changed(): void {
    if (!this.settled) return;
    this.note();
    if (this.timer === undefined && this.seen !== this.written) this.timer = setTimeout(() => void this.flush(), this.wait);
  }
  /** writes now what is not written yet (the page may go) */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.settled) return this.work;
    this.note();
    return (this.work = this.work.then(() => this.write()));
  }
  private noted = '';
  private note(): void {
    const mark = this.d.mark();
    if (mark !== this.seen) this.n++;
    this.seen = mark;
    const { asset, unsaved, making } = this.d.now();
    const k: Note = { id: this.entry, asset, n: this.n, ...(making ? { making } : {}) };
    const text = unsaved || making ? JSON.stringify(k) : '';
    if (text === this.noted) return;
    this.noted = text;
    try {
      if (text) this.tab?.setItem(TAB_KEY, text);
      else this.tab?.removeItem(TAB_KEY);
    } catch {
      /* then the page asks after a reload */
    }
  }
  private async write(): Promise<void> {
    const mark = this.d.mark();
    if (mark === this.written) return;
    this.note(); // first: when the page goes, nothing runs after the write
    const now = this.d.take();
    const from = Date.now();
    try {
      if (now) {
        await this.store.put({ ...now, id: this.entry, v: DRAFT_FORM, at: from, n: this.n });
        this.has = true;
        this.d.kept?.();
      } else if (this.has) {
        await this.store.remove(this.entry);
        this.has = false;
      }
      this.written = mark;
      // large labels take long to write: then less often
      this.wait = Math.max(this.d.wait ?? 400, 5 * (Date.now() - from));
    } catch {
      this.written = mark; // not again before the next change
      if (now && !this.told) {
        this.told = true;
        this.d.failed();
      }
    }
  }
  private async all(asset: string): Promise<Draft[]> {
    const all = await this.store.all().catch(() => []);
    return all.filter((d) => d.v === DRAFT_FORM && d.asset === asset).sort((a, b) => b.at - a.at);
  }
  /** the unsaved work of this tab on this image, from before a reload; null: there was none */
  async own(asset: string): Promise<Own | null> {
    const k = this.before;
    if (!k || (k.asset !== null && k.asset !== asset)) return null;
    const draft = (await this.all(asset)).find((d) => d.id === k.id) ?? null;
    // of two pages that start with the same note, one goes on with it
    const elsewhere = (await this.alive.others(this.page)).some((p) => p.has === k.id || (p.wants === k.id && p.page < this.page));
    return { draft: elsewhere ? null : draft, whole: !!draft && draft.n === k.n && !k.making, elsewhere };
  }
  /** an entry is about to be brought back: nothing is written until `adopt` or `settle` */
  hold(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.held = true;
  }
  /** the page shows the work of this entry now, and goes on in it. What it had in its own entry stays there, for later */
  adopt(d: Draft): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.before = null;
    this.held = false;
    this.entry = d.id;
    this.has = true;
    this.n = d.n ?? 0;
    this.seen = this.d.mark(); // the same work: the note says so until the next change
    this.written = '';
    this.noted = '';
    void this.flush();
  }
  /** nothing is brought back by itself: this page has an entry of its own. An older one stays, and is asked about */
  settle(): void {
    if (this.settled) return;
    this.before = null;
    this.held = false;
    this.changed();
  }
  /** the entries for this image that no open page has, the latest first. None when the browser keeps nothing */
  async find(asset: string): Promise<Draft[]> {
    const mine = (await this.all(asset)).filter((d) => d.id !== this.entry);
    if (!mine.length) return [];
    const open = await this.alive.others(this.page);
    return mine.filter((d) => !open.some((p) => p.has === d.id || p.wants === d.id));
  }
  /** no other page has taken it since */
  async free(id: string): Promise<boolean> {
    return !(await this.alive.others(this.page)).some((p) => p.has === id || p.wants === id);
  }
  remove(id: string): Promise<unknown> {
    return this.store.remove(id).catch(() => {});
  }
}

/** "14:32", with the day when it was another one */
export function draftTime(at: number, now: Date = new Date()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  if (d.toDateString() === now.toDateString()) return time;
  const year = d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' as const };
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...year })}, ${time}`;
}
