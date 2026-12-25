// A site that is served inside another one (docs/dev/DEPLOY.md): the sandbox at `staging/` (issue #377) and the preview of pull
// request <n> at `pr-<n>/`, both under the live site. A browser keeps one storage for the whole origin, so without this module they
// would share drafts, names and settings with the live site. The first script of each page (start.ts, ng-early.ts) calls
// `keepStorageApart` before any code that reads or keeps something. It prevents mix-ups. It is no protection against harmful code:
// that needs an address of its own (issue #68).

/** The path of a nested site, relative to the site around it. */
export const NESTED_SITE = /^(?:pr-\d+|staging)\//;

/** The path under which a server looks for a file: it reads encoded characters first, and then what "//", "." and ".." mean. */
export function servedPath(href: string): string {
  const u = new URL(href);
  // but "%" and the backslash stay as they are: a URL would read more into them than a server does
  u.pathname = u.pathname.replace(/%(?!25|5c)[2-7][0-9a-f]/gi, decodeURIComponent).replace(/\/{2,}/g, '/');
  return u.pathname;
}

/**
 * The nested site that a page belongs to, `staging` or `pr-<n>`, or null: the live site, or a site served by itself. The browser
 * looks for the scripts of a page next to the address as it is written, so an oddly encoded address can give the page of one site
 * with the scripts of another. It is the live site only if both are.
 */
export function nestedSite(href: string): string | null {
  for (const address of [href, new URL('.', href).href]) {
    const root = servedPath(address).replace(/(?:\/ng)?\/[^/]*$/, ''); // without the file name; ng/ is the viewer's page
    const name = root.slice(root.lastIndexOf('/') + 1);
    if (NESTED_SITE.test(`${name}/`)) return name;
  }
  return null;
}

/** The entries of `store` whose names start with `prefix`, as a Storage of their own in which they have no prefix. */
export function storageUnder(store: Storage, prefix: string): Storage {
  const names = () =>
    Object.keys(store)
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length));
  const own: Record<string, unknown> = {
    getItem: (k: string) => store.getItem(prefix + k),
    setItem: (k: string, v: string) => store.setItem(prefix + k, v),
    removeItem: (k: string) => store.removeItem(prefix + k),
    key: (i: number) => names()[i] ?? null,
    clear: () => names().forEach((k) => store.removeItem(prefix + k)),
  };
  const method = (k: string | symbol) => typeof k === 'symbol' || Object.hasOwn(own, k);
  const item = (k: string | symbol) => (typeof k === 'symbol' ? undefined : (store.getItem(prefix + k) ?? undefined));
  return new Proxy({} as Storage, {
    get: (_, k) => (k === 'length' ? names().length : method(k) ? own[k as string] : item(k)),
    set: (_, k, v) => !method(k) && (store.setItem(prefix + String(k), String(v)), true),
    has: (_, k) => k === 'length' || method(k) || item(k) !== undefined,
    deleteProperty: (_, k) => (store.removeItem(prefix + String(k)), true),
    ownKeys: names,
    getOwnPropertyDescriptor: (_, k) =>
      item(k) === undefined ? undefined : { value: item(k), writable: true, enumerable: true, configurable: true },
  });
}

/** What of a window this module changes. */
export type StorageWindow = Pick<Window, 'localStorage' | 'sessionStorage'> & {
  location: { href: string };
  IDBFactory?: { prototype: IDBFactory };
  BroadcastChannel?: typeof BroadcastChannel;
};

/**
 * On a page of a nested site, everything the page keeps in the browser gets that site's name in front: localStorage, sessionStorage,
 * IndexedDB databases and the channels between tabs. On every other page nothing changes, so what the live site has kept stays
 * where it is. Returns the nested site. Throws when the browser does not allow it: the page then does not start, and mixes nothing.
 */
export function keepStorageApart(w: StorageWindow): string | null {
  const site = nestedSite(w.location.href);
  if (!site) return null;
  const prefix = `${site}/`;
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    let at: object | null = w;
    while (at && !Object.getOwnPropertyDescriptor(at, name)) at = Object.getPrototypeOf(at) as object | null;
    const { get } = Object.getOwnPropertyDescriptor(at ?? {}, name) ?? {};
    if (!at) continue; // a browser without this storage
    if (!get) throw new Error(`${name} cannot be kept apart from the live site's`);
    let store: Storage | undefined;
    // asked for when it is used: a browser that blocks storage refuses then, as it does without this module
    const mine = () => (store ??= storageUnder(get.call(w) as Storage, prefix));
    Object.defineProperty(w, name, { configurable: true, enumerable: true, get: mine });
  }
  const db = w.IDBFactory?.prototype;
  if (db) {
    const { open, deleteDatabase, databases } = db;
    db.open = function (name, ...version) {
      return open.call(this, prefix + name, ...version);
    };
    db.deleteDatabase = function (name) {
      return deleteDatabase.call(this, prefix + name);
    };
    if (databases as unknown)
      // not in every browser
      db.databases = async function () {
        const all = await databases.call(this);
        return all.filter((d) => d.name?.startsWith(prefix)).map((d) => ({ ...d, name: d.name!.slice(prefix.length) }));
      };
  }
  const Channel = w.BroadcastChannel;
  if (Channel)
    w.BroadcastChannel = class extends Channel {
      constructor(name: string) {
        super(prefix + name);
      }
    };
  return site;
}
