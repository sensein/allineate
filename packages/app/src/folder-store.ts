// Folders that the person asked this browser to remember (issue #269): the directory handle, and what they said about its images, in
// IndexedDB. A handle is not a permission: the browser asks again on the next visit, and offers to keep the answer.
// https://developer.chrome.com/blog/persistent-permissions-for-the-file-system-access-api
import type { Facts } from './facts.js';
import type { DirHandle } from './folder.js';

export interface KeptFolder {
  key: number;
  name: string;
  handle: DirHandle;
  /** by path */
  facts: [string, Facts][];
}
const STORE = 'folders';
const KEPT = 8;

const open = (): Promise<IDBDatabase> =>
  new Promise((res, rej) => {
    const r = indexedDB.open('allineate-folders', 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'key' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error ?? new Error('IndexedDB'));
  });
async function run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise((res, rej) => {
      const r = f(db.transaction(STORE, mode).objectStore(STORE));
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error ?? new Error('IndexedDB'));
    });
  } finally {
    db.close();
  }
}
/** the remembered folders, the latest first; none when the browser keeps nothing */
export const keptFolders = async (): Promise<KeptFolder[]> => {
  const all = await run('readonly', (s) => s.getAll() as IDBRequest<KeptFolder[]>).catch(() => []);
  return all.sort((a, b) => b.key - a.key);
};
/** the remembered folder that is this one */
export async function keptAs(d: DirHandle): Promise<KeptFolder | undefined> {
  for (const k of await keptFolders()) if (await d.isSameEntry?.(k.handle).catch(() => false)) return k;
  return undefined;
}
export const forgetFolder = (key: number): Promise<unknown> => run('readwrite', (s) => s.delete(key));
/** forgets this folder: the entry `key`, and any other entry of it (another tab may have made one) */
export async function forgetSame(d: DirHandle, key: number | null): Promise<void> {
  if (key !== null) await forgetFolder(key);
  for (const k of await keptFolders()) if (await d.isSameEntry?.(k.handle).catch(() => false)) await forgetFolder(k.key);
}
export async function keepFolder(f: KeptFolder): Promise<void> {
  await run('readwrite', (s) => s.put(f));
  for (const old of (await keptFolders()).slice(KEPT)) await forgetFolder(old.key);
}
