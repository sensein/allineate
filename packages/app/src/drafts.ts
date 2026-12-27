// Unsaved work on an image, kept in this browser while a person draws (issue #492): a reload, or a tablet that drops the page, then loses
// nothing. One entry for each open page, written shortly after each change, and gone once the work is saved or discarded. An entry of a page
// that is still open belongs to it (it answers when another page asks); any other one can be brought back.
import {
  DELETED_KEY,
  forAllTabs,
  openPages,
  readNote,
  session,
  TAB_KEY,
  type Alive,
  type FirstWord,
  type Note,
  type Page,
  type Session,
} from './drafts-pages.js';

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
const STORE = 'drafts';
const DONE = 'done';
const DONE_FOR = 30 * 24 * 3600 * 1000;
/** for all tabs: when the page of an entry last went ({ id: time }) */
const LEFT_KEY = 'hw-drafts-left';

/** What stays of an entry that was saved, deleted or taken over: up to which change it went. A tab that still has its note then knows that
 *  nothing is missing */
export interface Done {
  id: string;
  n: number;
  at: number;
  /** a person deleted it in another tab. `work`: what was deleted, for Drafts.deletedFor */
  deleted?: boolean;
  work?: Draft;
}

/** where the entries are: IndexedDB in the page, a map in tests */
export interface DraftStore {
  /** opens it, and removes what was deleted long enough ago. A page that goes can still write to an open one, and has no time to open it */
  open?(): Promise<unknown>;
  all(): Promise<Draft[]>;
  done(): Promise<Done[]>;
  /** `was`: this entry takes its place, both at once */
  put(d: Draft, was?: Done): Promise<unknown>;
  remove(done: Done): Promise<unknown>;
  /** as `remove`, and the work itself stays for its own tab (Done.work). Not when that tab has written it since */
  del(d: Draft, done: Done): Promise<unknown>;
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
async function run<T>(
  mode: IDBTransactionMode,
  f: (drafts: IDBObjectStore, done: IDBObjectStore) => IDBRequest<T>,
  more = false,
): Promise<T> {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction([STORE, DONE], mode);
    const r = f(t.objectStore(STORE), t.objectStore(DONE));
    // when the transaction is through, not the request: a full disk is told only then
    t.oncomplete = () => res(r.result);
    t.onerror = t.onabort = () => rej(t.error ?? new Error('IndexedDB'));
    if (!more) t.commit?.(); // more: other requests follow from this one
  });
}
const away = (drafts: IDBObjectStore, done: IDBObjectStore, d: Done) => {
  done.put(d);
  return drafts.delete(d.id);
};
/** deleted work that no tab can have back any more goes, and notes of entries that went long ago */
async function clean(): Promise<Done[]> {
  const all = await run('readonly', (_s, done) => done.getAll() as IDBRequest<Done[]>);
  const over = (d: Done) => !!d.work && Date.now() - d.at > Drafts.deletedFor;
  const old = (d: Done) => Date.now() - d.at > DONE_FOR;
  for (const d of all.filter((q) => over(q) || old(q)))
    await run('readwrite', (_s, done) => (old(d) ? done.delete(d.id) : done.put({ ...d, work: undefined })) as IDBRequest<unknown>).catch(
      () => {},
    );
  if (!all.some((d) => d.work && !over(d))) forAllTabs()?.removeItem(DELETED_KEY);
  return all.map((d) => (over(d) ? { ...d, work: undefined } : d));
}
export const browserDrafts: DraftStore = {
  open: clean,
  all: () => run('readonly', (s) => s.getAll() as IDBRequest<Draft[]>),
  done: clean,
  put: (d, was) =>
    run('readwrite', (s, done) => {
      if (was) away(s, done, was);
      done.delete(d.id); // its own tab has it again
      return s.put(d);
    }),
  remove: (d) => run('readwrite', (s, done) => away(s, done, d)),
  del: (d, gone) =>
    run(
      'readwrite',
      (s, done) => {
        const r = s.get(d.id) as IDBRequest<Draft | undefined>;
        r.onsuccess = () => {
          if (r.result?.at === d.at) away(s, done, { ...gone, work: r.result });
        };
        return r;
      },
      true,
    ),
};

/** when the page of each entry last went, of those that may be loading again */
function leftNow(all: Session | null): Record<string, number> {
  try {
    const l = JSON.parse(all?.getItem(LEFT_KEY) ?? '{}') as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(l).filter((e): e is [string, number] => typeof e[1] === 'number' && Date.now() - e[1] < Drafts.loading),
    );
  } catch {
    return {};
  }
}
/** for a page without the app: deleted work goes when its time is over */
export const forgetDeleted = (): void => void clean().catch(() => {});

/** the unsaved work of this tab from before a reload. draft: null when it cannot be had; whole: every change is in it;
 *  elsewhere: another open page has it (a tab that was duplicated) */
export interface Own {
  draft: Draft | null;
  whole: boolean;
  elsewhere: boolean;
  /** a person deleted it in another tab. draft: null when that is too long ago to have it back */
  deleted?: boolean;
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
  all?: Session | null;
  first?: FirstWord;
  wait?: number;
}
/** One rule holds for all that a tab keeps: it is replaced only after it was brought back. So a page writes no entry until it has looked at
 *  the one of its tab (`own`, then `adopt` or `settle`), and goes on in that same entry; or in a new one, when the person was first (`touched`). */
export class Drafts {
  /** ms that a page may take from its going until its first script speaks: nobody is asked about its work before. On a processor 6 times slower and
   *  a line of 400 kbit/s it took 1.3 s (#575); a computer that starts the whole browser again takes longer */
  static loading = 30_000;
  /** ms: work that a person deleted while its tab may still have been loading. That tab gets it back for so long, and no other one sees it (#575) */
  static deletedFor = 10 * 60_000;
  private readonly page: string;
  private readonly from = Date.now();
  private readonly mine: string | null; // the entry that the tab had when this page started
  private heard: (p: Page) => void = () => {};
  private later = 0;
  private lookedAt = 0;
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
  private shared: Session | null;

  constructor(private d: DraftsDeps) {
    this.store = d.store ?? browserDrafts;
    this.alive = d.alive ?? openPages;
    this.tab = d.tab === undefined ? session() : d.tab;
    this.wait = d.wait ?? 400;
    this.before = readNote(this.tab);
    void this.store.open?.().catch(() => {}); // at once: the person may draw and reload before the page looks into it
    this.mine = this.before?.id ?? null;
    this.shared = d.all === undefined ? forAllTabs() : d.all;
    const first = d.first ?? (globalThis as { __hwOpen?: FirstWord }).__hwOpen;
    this.page = first?.page ?? crypto.randomUUID();
    this.alive.hold(
      () => ({ page: this.page, has: this.entry, wants: this.first ? null : (this.before?.id ?? null) }),
      (p) => this.heard(p),
    );
    first?.end();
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
    this.goes();
    if (!this.personFirst()) return this.work;
    this.note();
    const last = this.write();
    return (this.work = Promise.all([this.work, last]).then(() => {}));
  }
  /** other tabs do not ask about the work of a page that may only be loaded again */
  private goes(): void {
    try {
      const id = this.settled ? (this.has || this.d.now().unsaved ? this.entry : null) : (this.before?.id ?? this.entry);
      if (id) this.shared?.setItem(LEFT_KEY, JSON.stringify({ ...leftNow(this.shared), [id]: Date.now() }));
    } catch {
      /* then a tab may ask too soon, and its question closes when this one is back */
    }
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
    const gone = done.find((d) => d.id === k.id);
    const draft = all.find((d) => d.id === k.id) ?? all.find((d) => d.id === k.was) ?? gone?.work ?? null;
    if (!draft) {
      if (gone?.deleted) return { draft, whole: false, elsewhere: false, deleted: true };
      if (gone && gone.n >= k.n && !k.making) return null; // saved, deleted or brought back elsewhere, with every change
      return { draft, whole: false, elsewhere: false };
    }
    // of two pages that start with the same note, one goes on with it
    const elsewhere = (await this.alive.others(this.page)).some((p) => p.has === k.id || (p.wants === k.id && p.page < this.page));
    return {
      draft: elsewhere ? null : draft,
      whole: draft.n === k.n && !k.making,
      elsewhere,
      ...(draft === gone?.work ? { deleted: true } : {}),
    };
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
  /** The entries for this image that no page has, the latest first: neither an open one, nor one that may still be loading (then `waits`). None when
   *  the browser keeps nothing */
  async find(asset: string): Promise<Draft[]> {
    this.lookedAt = Date.now();
    this.later = 0;
    const mine = (await this.all(asset)).filter((d) => d.id !== this.entry);
    if (!mine.length) return [];
    const open = await this.alive.others(this.page);
    const left = mine.filter((d) => !open.some((p) => p.has === d.id || p.wants === d.id));
    this.later = Math.max(0, ...left.map((d) => this.loading(d.id)));
    return left.filter((d) => !this.loading(d.id));
  }
  /** `find` may have more: work whose page may still be loading. now: it is time to look again */
  get waits(): { more: boolean; now: boolean } {
    return { more: this.later > 0, now: Date.now() - this.lookedAt >= Math.min(this.later, Drafts.loading) };
  }
  /** ms: so long the page of this entry may still be loading. It went a moment ago; or this tab started again a moment ago, and all others with it,
   *  as after a restart of the browser */
  private loading(id: string): number {
    if (id === this.mine) return 0;
    const from = Math.max(leftNow(this.shared)[id] ?? 0, this.mine ? this.from : 0);
    return Math.max(0, from + Drafts.loading - Date.now());
  }
  /** no other page has it, or may have it in a moment */
  async free(id: string): Promise<boolean> {
    return !this.loading(id) && !(await this.alive.others(this.page)).some((p) => p.has === id || p.wants === id);
  }
  /** calls `f` when another page says that this entry is its own. Until the function that it returns is called */
  watch(id: string, f: () => void): () => void {
    this.heard = (p) => {
      if (p.has === id || p.wants === id) f();
    };
    return () => void (this.heard = () => {});
  }
  /** The person deleted it: no page offers it any more. When it may be the work of another tab, that one can have it back for a while */
  async remove(d: Draft): Promise<void> {
    const done = { ...this.done(d), deleted: true };
    if (d.id === this.mine) return void (await this.store.remove(this.done(d)).catch(() => {}));
    try {
      this.shared?.setItem(DELETED_KEY, String(done.at));
    } catch {
      /* then the next start of the app removes it, and not the front page */
    }
    await this.store.del(d, done).catch(() => {});
    setTimeout(() => void this.store.open?.().catch(() => {}), Drafts.deletedFor + 1000);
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
