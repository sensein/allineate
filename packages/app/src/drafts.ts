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
  /** how to open the image again (demo/shell.js); not there for files of the person's computer, and in entries from before this was kept */
  open?: unknown;
  state: S;
}
export const DRAFT_FORM = 1;
const TAB_KEY = 'hw-draft';
const CHANNEL = 'allineate-drafts';
const ASK = 'who is open?';
const STORE = 'drafts';
const DONE = 'done';
const DONE_FOR = 30 * 24 * 3600 * 1000;

/** What stays of an entry that was saved, deleted or taken over: up to which change it went. A tab that still has its note then knows that
 *  nothing is missing */
export interface Done {
  id: string;
  n: number;
  at: number;
}

/** where the entries are: IndexedDB in the page, a map in tests */
export interface DraftStore {
  /** opens it. A page that goes can still write to an open one, and has no time to open it */
  open?(): Promise<unknown>;
  all(): Promise<Draft[]>;
  done(): Promise<Done[]>;
  /** `was`: this entry takes its place, both at once */
  put(d: Draft, was?: Done): Promise<unknown>;
  remove(done: Done): Promise<unknown>;
}
// The store stays open: a page that goes has no time to open it, but a change that is given to an open one at that moment is still written
let opened: Promise<IDBDatabase> | null = null;
const open = (): Promise<IDBDatabase> =>
  (opened ??= new Promise<IDBDatabase>((res, rej) => {
    const r = indexedDB.open('allineate-drafts', 2);
    r.onupgradeneeded = () => {
      for (const n of [STORE, DONE]) if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n, { keyPath: 'id' });
    };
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
async function run<T>(mode: IDBTransactionMode, f: (drafts: IDBObjectStore, done: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction([STORE, DONE], mode);
    const r = f(t.objectStore(STORE), t.objectStore(DONE));
    // when the transaction is through, not the request: a full disk is told only then
    t.oncomplete = () => res(r.result);
    t.onerror = t.onabort = () => rej(t.error ?? new Error('IndexedDB'));
    t.commit?.();
  });
}
const away = (drafts: IDBObjectStore, done: IDBObjectStore, d: Done) => {
  done.put(d);
  return drafts.delete(d.id);
};
export const browserDrafts: DraftStore = {
  open,
  all: () => run('readonly', (s) => s.getAll() as IDBRequest<Draft[]>),
  async done() {
    const all = await run('readonly', (_s, done) => done.getAll() as IDBRequest<Done[]>);
    const old = all.filter((d) => Date.now() - d.at > DONE_FOR).map((d) => d.id);
    for (const id of old) await run('readwrite', (_s, done) => done.delete(id)).catch(() => {});
    return all;
  },
  put: (d, was) =>
    run('readwrite', (s, done) => {
      if (was) away(s, done, was);
      return s.put(d);
    }),
  remove: (d) => run('readwrite', (s, done) => away(s, done, d)),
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
  /** the entry of another tab that this one takes the place of, until that is written */
  was?: string;
  /** a shape or a change was still being made: no entry has it */
  making?: boolean;
}
function readNote(tab: Session | null): Note | null {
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
  /** the person changed something on this page. What the page still draws by itself does not count */
  touched?(): boolean;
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
 *  the one of its tab (`own`, then `adopt` or `settle`), and goes on in that same entry; or in a new one, when the person was first (`touched`). */
export class Drafts {
  private readonly page = crypto.randomUUID();
  private entry: string = crypto.randomUUID();
  private before: Note | null;
  private first = false;
  private held = false;
  private replaces: Draft | null = null;
  private n = 0;
  private seen = '';
  private written = '';
  private has = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private work: Promise<void> = Promise.resolve();
  private wait: number;
  private told = false;
  private failed = false;
  /** The page has gone (`pagehide`), and what the tab noted stays as it is. The browser now stops the shape that is being filled. A note without it
   *  would say that nothing is missing */
  gone = false;
  private store: DraftStore;
  private alive: Alive;
  private tab: Session | null;

  constructor(private d: DraftsDeps) {
    this.store = d.store ?? browserDrafts;
    this.alive = d.alive ?? openPages;
    this.tab = d.tab === undefined ? session() : d.tab;
    this.wait = d.wait ?? 400;
    this.before = readNote(this.tab);
    void this.store.open?.().catch(() => {}); // at once: the person may draw and reload before the page looks into it
    this.alive.hold(() => ({ page: this.page, has: this.entry, wants: this.first ? null : (this.before?.id ?? null) }));
  }
  /** the entry of this page */
  get id(): string {
    return this.entry;
  }
  /** this page has an entry now */
  get kept(): boolean {
    return this.has;
  }
  /** the last write failed, as without room: the browser does not have what is unsaved here */
  get failing(): boolean {
    return this.failed;
  }
  /** nothing of this tab waits to be brought back: this page may write */
  get settled(): boolean {
    return (this.before === null || this.first) && !this.held;
  }
  /** the page has looked at what its tab had before a reload. Also when the person went first: the last change from before may be missing */
  get looked(): boolean {
    return this.before === null && !this.held;
  }
  /** A person who changes something before the page has found the work from before the reload goes first: what they do is kept from now on, and the
   *  older work stays in the browser and is asked about. Else the next reload brought back the older work, in place of what was saved since */
  private personFirst(): boolean {
    if (this.gone) return false;
    if (this.before && !this.held && this.d.touched?.()) this.first = true;
    return this.settled;
  }
  /** something happened: it is written a little later, and once for many changes in a row */
  changed(): void {
    if (!this.personFirst()) return;
    this.note();
    if (this.seen === this.written) return;
    // saved or discarded: the entry goes at once, also when writes take long
    if (!this.d.now().unsaved) void this.flush();
    else this.timer ??= setTimeout(() => void this.flush(), this.wait);
  }
  /** writes now what is not written yet (the page may go) */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.personFirst()) return this.work;
    this.note();
    return (this.work = this.work.then(() => this.write()));
  }
  /** The page may go now, and nothing runs after that: the write does not wait for an earlier one to answer. The store does them in this order */
  leave(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.personFirst()) return this.work;
    this.note();
    const last = this.write();
    return (this.work = Promise.all([this.work, last]).then(() => {}));
  }
  private noted: string | null = null; // null: what the tab has is not of this page
  private note(): void {
    if (this.gone) return;
    const mark = this.d.mark();
    if (mark !== this.seen) this.n++;
    this.seen = mark;
    const { asset, unsaved, making } = this.d.now();
    const k: Note = {
      id: this.entry,
      asset,
      n: this.n,
      ...(this.replaces ? { was: this.replaces.id } : {}),
      ...(making ? { making } : {}),
    };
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
    if (mark === this.written && !this.failed) return;
    this.note(); // first: when the page goes, nothing runs after the write
    const now = this.d.take();
    const from = Date.now();
    const had = this.has;
    // set before the store answers: another write may start in between (leave)
    this.written = mark; // also when it fails: not again before the next change
    this.has = !!now;
    try {
      if (now) {
        const old = this.replaces;
        await this.store.put({ ...now, id: this.entry, v: DRAFT_FORM, at: from, n: this.n }, old ? this.done(old) : undefined);
        if (this.replaces === old) this.replaces = null;
        this.d.kept?.();
      } else {
        const old = this.replaces;
        // both at once: the page may be gone before the first one answers
        await Promise.all([old && this.store.remove(this.done(old)), had && this.store.remove({ id: this.entry, n: this.n, at: from })]);
        if (this.replaces === old) this.replaces = null;
      }
      this.failed = false;
      // large labels take long to write: then less often
      this.wait = Math.max(this.d.wait ?? 400, 5 * (Date.now() - from));
    } catch {
      this.failed = !!now;
      if (had) this.has = true; // the entry may still be there
      if (now && !this.told) {
        this.told = true;
        this.d.failed();
      }
    }
  }
  private done = (d: Draft): Done => ({ id: d.id, n: d.n ?? 0, at: Date.now() });
  private async all(asset: string): Promise<Draft[]> {
    const all = await this.store.all().catch(() => []);
    return all.filter((d) => d.v === DRAFT_FORM && d.asset === asset).sort((a, b) => b.at - a.at);
  }
  /** the unsaved work of this tab on this image, from before a reload; null: there was none */
  async own(asset: string): Promise<Own | null> {
    const k = this.before;
    if (!k || (k.asset !== null && k.asset !== asset)) return null;
    const [all, done] = await Promise.all([this.all(asset), this.store.done().catch((): Done[] => [])]);
    const draft = all.find((d) => d.id === k.id) ?? all.find((d) => d.id === k.was) ?? null;
    if (!draft) {
      const gone = done.find((d) => d.id === k.id);
      if (gone && gone.n >= k.n && !k.making) return null; // saved, deleted or brought back elsewhere, with every change
      return { draft, whole: false, elsewhere: false };
    }
    // of two pages that start with the same note, one goes on with it
    const elsewhere = (await this.alive.others(this.page)).some((p) => p.has === k.id || (p.wants === k.id && p.page < this.page));
    return { draft: elsewhere ? null : draft, whole: draft.n === k.n && !k.making, elsewhere };
  }
  /** an entry is about to be brought back: nothing is written until `adopt` or `settle` */
  hold(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.held = true;
  }
  /** The page shows the work of this entry now, and goes on in it. `other`: it was that of another tab, and moves into a new entry of this one;
   *  what this page had in its own stays there, for later */
  adopt(d: Draft, other = false): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.before = null;
    this.held = false;
    this.entry = other ? crypto.randomUUID() : d.id;
    this.replaces = other ? d : null;
    this.has = !other;
    this.n = d.n ?? 0;
    this.seen = this.d.mark(); // the same work: the note says so until the next change
    this.written = '';
    this.noted = null;
    void this.flush();
  }
  /** nothing is brought back by itself: this page has an entry of its own. An older one stays, and is asked about */
  settle(): void {
    if (this.looked) return;
    this.before = null;
    this.held = false;
    this.changed();
  }
  /** The viewer's page was loaded again, and shows the same work (#568). Its mark is another one, but nothing has changed: a page that starts
   *  now must not miss a change that there never was */
  same(): void {
    const mark = this.d.mark();
    if (this.seen === this.written) this.written = mark;
    this.seen = mark;
    this.changed();
  }
  /** Has the browser all that is not saved now? As the store says, not `has`: a write may have failed. No, when it does not answer in time */
  async whole(limit = 5000): Promise<boolean> {
    const asks = this.flush().then(async () => {
      const { entry, n } = this;
      return (await this.store.all()).some((d) => d.id === entry && d.n === n);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((r) => (timer = setTimeout(() => r(false), limit)));
    return Promise.race([asks.catch(() => false), late]).finally(() => clearTimeout(timer));
  }
  /** What this page has now could not be shown again (#568): it stays in its entry, as that of another tab, and is asked about. The page goes on
   *  in a new one. False: the browser did not keep all of it (whole) */
  async setAside(limit?: number): Promise<boolean> {
    const kept = await this.whole(limit);
    this.entry = crypto.randomUUID();
    this.has = false;
    this.replaces = null;
    this.n = 0;
    this.seen = this.written = '';
    return kept;
  }
  /** the entries for this image that no open page has, the latest first. None when the browser keeps nothing */
  async find(asset: string): Promise<Draft[]> {
    const mine = (await this.all(asset)).filter((d) => d.id !== this.entry);
    if (!mine.length) return [];
    const open = await this.alive.others(this.page);
    return mine.filter((d) => !open.some((p) => p.has === d.id || p.wants === d.id));
  }
  /** the entries for any image that no open page has, the latest first: while no image is open, the page says what waits (start-panel.ts) */
  async waiting(): Promise<Draft[]> {
    const all = (await this.store.all().catch(() => [])).filter((d) => d.v === DRAFT_FORM && d.id !== this.entry);
    if (!all.length) return [];
    const open = await this.alive.others(this.page);
    return all.filter((d) => !open.some((p) => p.has === d.id || p.wants === d.id)).sort((a, b) => b.at - a.at);
  }
  /** no other page has taken it since */
  async free(id: string): Promise<boolean> {
    return !(await this.alive.others(this.page)).some((p) => p.has === id || p.wants === id);
  }
  async remove(d: Draft): Promise<void> {
    await this.store.remove(this.done(d)).catch(() => {});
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
