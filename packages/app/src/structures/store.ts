// The review sets a person opened and their answers, in this browser (IndexedDB), so that a reload or a break loses nothing. Each is
// kept under the SHA-256 of the set's file.
export interface KeptReview {
  sha256: string;
  title: string;
  /** the text of the set */
  set: string;
  /** the answers as in the file to send back */
  answers: string;
  total: number;
  done: number;
  /** the answers were saved to a file after the last change */
  saved: boolean;
  at: number;
}
const STORE = 'reviews';
const KEEP = 30;

const open = (): Promise<IDBDatabase> =>
  new Promise((res, rej) => {
    const r = indexedDB.open('allineate-reviews', 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'sha256' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error ?? new Error('IndexedDB'));
  });
async function run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise((res, rej) => {
      const t = db.transaction(STORE, mode);
      const r = f(t.objectStore(STORE));
      t.oncomplete = () => res(r.result);
      t.onerror = t.onabort = () => rej(t.error ?? r.error ?? new Error('IndexedDB'));
    });
  } finally {
    db.close();
  }
}
/** the latest first; none when the browser keeps nothing */
export const keptReviews = async (): Promise<KeptReview[]> =>
  (await run('readonly', (s) => s.getAll() as IDBRequest<KeptReview[]>).catch(() => [])).sort((a, b) => b.at - a.at);
export const keptReview = (sha256: string): Promise<KeptReview | undefined> =>
  run('readonly', (s) => s.get(sha256) as IDBRequest<KeptReview | undefined>).catch(() => undefined);
export async function keepReview(r: KeptReview): Promise<void> {
  await run('readwrite', (s) => s.put(r));
}
/** Old reviews go when there are many, but never one with answers that were not saved to a file. */
export async function tidyReviews(): Promise<void> {
  for (const r of (await keptReviews()).slice(KEEP)) if (r.saved || !r.done) await run('readwrite', (s) => s.delete(r.sha256));
}
