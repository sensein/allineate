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

/** which pages are open now, by the ids of their entries */
export interface Alive {
  hold(id: string): void;
  ids(): Promise<ReadonlySet<string>>;
}
/** Open pages answer each other. Not with Web Locks: those are one for all sites at this address, the previews too (front/nested-site.ts) */
export const openPages: Alive = {
  hold(id) {
    const c = new BroadcastChannel(CHANNEL);
    c.onmessage = (e) => {
      if (e.data === ASK) c.postMessage(id);
    };
  },
  async ids() {
    const c = new BroadcastChannel(CHANNEL);
    const ids = new Set<string>();
    c.onmessage = (e) => {
      if (typeof e.data === 'string' && e.data !== ASK) ids.add(e.data);
    };
    c.postMessage(ASK);
    await new Promise((r) => setTimeout(r, 600));
    c.close();
    return ids;
  },
};
type Session = Pick<Storage, 'getItem' | 'setItem'>;
const session = (): Session | null => {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
};

export interface DraftsDeps {
  /** the work that is not saved now; null: there is none */
  take(): Omit<Draft, 'id' | 'v' | 'at'> | null;
  /** changes whenever `take` would give something else */
  mark(): string;
  /** the browser does not keep it (no room, or no storage): said once */
  failed(): void;
  /** it was written */
  kept?(): void;
  store?: DraftStore;
  alive?: Alive;
  tab?: Session | null;
  wait?: number;
}
export class Drafts {
  readonly id = crypto.randomUUID();
  /** the entry that this tab wrote before it was loaded again */
  readonly before: string | null = null;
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
    try {
      this.before = this.tab?.getItem(TAB_KEY) ?? null;
    } catch {
      /* storage that is turned off */
    }
    this.alive.hold(this.id);
  }
  /** this page has an entry now */
  get kept(): boolean {
    return this.has;
  }
  /** something happened: it is written a little later, and once for many changes in a row */
  changed(): void {
    if (this.timer === undefined && this.d.mark() !== this.written) this.timer = setTimeout(() => void this.flush(), this.wait);
  }
  /** writes now what is not written yet (the page may go) */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    return (this.work = this.work.then(() => this.write()));
  }
  private mine(): void {
    try {
      this.tab?.setItem(TAB_KEY, this.id);
    } catch {
      /* then the page asks after a reload */
    }
  }
  private async write(): Promise<void> {
    const mark = this.d.mark();
    if (mark === this.written) return;
    const now = this.d.take();
    const from = Date.now();
    try {
      if (now) {
        this.mine(); // first: when the page goes, nothing runs after the write
        await this.store.put({ ...now, id: this.id, v: DRAFT_FORM, at: from });
        this.has = true;
        this.d.kept?.();
      } else if (this.has) {
        await this.store.remove(this.id);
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
  /** the entries for this image that no open page has, the latest first. None when the browser keeps nothing */
  async find(asset: string): Promise<Draft[]> {
    const all = await this.store.all().catch(() => []);
    const mine = all.filter((d) => d.v === DRAFT_FORM && d.asset === asset && d.id !== this.id).sort((a, b) => b.at - a.at);
    if (!mine.length) return [];
    const open = await this.alive.ids();
    return mine.filter((d) => !open.has(d.id));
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
