// The review sets a person opened and their answers, in this browser (IndexedDB), so that a reload or a break loses nothing. Each is
// kept under the SHA-256 of the set's file: the set once, and the answers of each person after each change.
export interface KeptReview {
  /** of the set and the person (reviewKey) */
  sha256: string;
  /** the SHA-256 of the set */
  of?: string;
  reviewer?: string;
  title: string;
  /** the answers as in the file to send back */
  answers: string;
  total: number;
  done: number;
  /** the answers were saved to a file after the last change */
  saved: boolean;
  at: number;
}
/** the name under which the answers of a person to a set are kept */
export const reviewKey = (sha256: string, person: string): string => `${sha256}|${person.trim().toLowerCase()}`;
export const setOf = (r: KeptReview): string => r.of ?? r.sha256;
const SETS = 'sets';
const REVIEWS = 'reviews';
const KEEP = 30;

const open = (): Promise<IDBDatabase> =>
  new Promise((res, rej) => {
    const r = indexedDB.open('allineate-reviews', 2);
    r.onupgradeneeded = () => {
      const have = r.result.objectStoreNames;
      if (!have.contains(REVIEWS)) r.result.createObjectStore(REVIEWS, { keyPath: 'sha256' });
      if (!have.contains(SETS)) r.result.createObjectStore(SETS, { keyPath: 'sha256' });
      // version 1 held the text of the set with the answers
      const old = r.transaction!.objectStore(REVIEWS).getAll();
      old.onsuccess = () => {
        for (const q of old.result as { sha256: string; set?: string }[])
          if (typeof q.set === 'string') r.transaction!.objectStore(SETS).put({ sha256: q.sha256, text: q.set });
      };
    };
    r.onsuccess = () => {
      // another tab with a later page: let it have the store
      r.result.onversionchange = () => r.result.close();
      res(r.result);
    };
    r.onblocked = () => rej(new Error('the store is in use'));
    r.onerror = () => rej(r.error ?? new Error('IndexedDB'));
  });
const PATIENCE = 20;
let patience = PATIENCE;
export const storeIsSlow = (): boolean => patience < PATIENCE;
/** the store did not answer in time. `done`: it did it after all */
export class StoreSlow extends Error {
  constructor(readonly done: Promise<unknown>) {
    super('the store does not answer');
  }
}
/**
 * Some browsers leave a request without any answer. That is a store that keeps nothing: nobody waits for it for good, and not long again.
 * Counted in steps of a quarter second, so that a page that was busy for a while does not take its own pause for that of the store.
 */
function run<T>(mode: IDBTransactionMode, stores: string[], f: (t: IDBTransaction) => () => T): Promise<T> {
  const work = transact(mode, stores, f).finally(() => (patience = PATIENCE));
  return new Promise((res, rej) => {
    let left = patience;
    let timer = 0;
    const wait = () => {
      if (left--) return void (timer = window.setTimeout(wait, 250));
      patience = 2;
      rej(new StoreSlow(work));
    };
    wait();
    work.then(res, rej).finally(() => clearTimeout(timer));
  });
}
async function transact<T>(mode: IDBTransactionMode, stores: string[], f: (t: IDBTransaction) => () => T): Promise<T> {
  const db = await open();
  try {
    return await new Promise((res, rej) => {
      const t = db.transaction(stores, mode);
      const result = f(t);
      t.oncomplete = () => res(result());
      t.onerror = t.onabort = () => rej(t.error ?? new Error('IndexedDB'));
    });
  } finally {
    db.close();
  }
}
const got =
  <T>(r: IDBRequest<T>) =>
  () =>
    r.result;
/** the latest first; none when the browser keeps nothing */
export const keptReviews = async (): Promise<KeptReview[]> =>
  (await run('readonly', [REVIEWS], (t) => got(t.objectStore(REVIEWS).getAll() as IDBRequest<KeptReview[]>)).catch(() => [])).sort(
    (a, b) => b.at - a.at,
  );
/** what was answered last for a set, whoever it was */
export const lastReview = async (sha256: string): Promise<KeptReview | undefined> => (await keptReviews()).find((r) => setOf(r) === sha256);
export const keptReview = (sha256: string): Promise<KeptReview | undefined> =>
  run('readonly', [REVIEWS], (t) => got(t.objectStore(REVIEWS).get(sha256) as IDBRequest<KeptReview | undefined>)).catch(() => undefined);
export const keptSet = async (sha256: string): Promise<string | undefined> =>
  (
    await run('readonly', [SETS], (t) => got(t.objectStore(SETS).get(sha256) as IDBRequest<{ text: string } | undefined>)).catch(
      () => undefined,
    )
  )?.text;
/** The text of a set, once. */
export const keepSet = (sha256: string, text: string): Promise<unknown> =>
  run('readwrite', [SETS], (t) => got(t.objectStore(SETS).put({ sha256, text })));
/**
 * Keep the answers. `merge` gets what the store holds now (another tab may have written it) and gives what to write, in one transaction, so
 * that nothing falls between; null: write nothing.
 */
export const keepReview = (sha256: string, merge: (now: KeptReview | undefined) => KeptReview | null): Promise<unknown> =>
  run('readwrite', [REVIEWS], (t) => {
    const s = t.objectStore(REVIEWS);
    const r = s.get(sha256) as IDBRequest<KeptReview | undefined>;
    r.onsuccess = () => {
      const next = merge(r.result);
      if (next) s.put(next);
    };
    return () => undefined;
  });
export const dropReview = (sha256: string): Promise<unknown> =>
  run('readwrite', [REVIEWS], (t) => got(t.objectStore(REVIEWS).delete(sha256)));
/** nothing is lost with it: its answers are in a file, or there are none. A half answer and a comment count, too. */
export function mayGo(r: Pick<KeptReview, 'saved' | 'done' | 'answers'>): boolean {
  if (r.saved || r.done) return r.saved;
  try {
    return !(JSON.parse(r.answers) as { answers?: unknown[] }).answers?.length;
  } catch {
    return true; // nothing that could be read again
  }
}
/** Old reviews go when there are many, but never one with answers that were not saved to a file. */
export async function tidyReviews(): Promise<void> {
  const all = await keptReviews();
  for (const r of all.slice(KEEP))
    if (mayGo(r)) {
      all.splice(all.indexOf(r), 1);
      const last = !all.some((q) => setOf(q) === setOf(r));
      await run('readwrite', [REVIEWS, SETS], (t) => {
        t.objectStore(REVIEWS).delete(r.sha256);
        if (last) t.objectStore(SETS).delete(setOf(r));
        return () => undefined;
      });
    }
}
