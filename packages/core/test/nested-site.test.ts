// The sandbox and the previews keep what they store apart from the live site (issue #377, src/nested-site.ts).
import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { keepStorageApart, nestedSite, type StorageWindow } from '../src/nested-site.js';

const LIVE = 'https://sensein.group/allineate/';

/** A Storage as a browser has it: the entries are properties of the object, the methods are not. */
class FakeStorage {
  [name: string]: unknown;
  getItem(k: string) {
    return Object.hasOwn(this, k) ? (this[k] as string) : null;
  }
  setItem(k: string, v: string) {
    this[k] = String(v);
  }
  removeItem(k: string) {
    delete this[k];
  }
}

/** One browser: what its origin keeps, and `open`, which makes the window of a page on it. */
function browser() {
  const local = new FakeStorage(),
    session = new FakeStorage(),
    databases = new Map<string, number | undefined>(),
    channels: string[] = [];
  const open = (href: string) => {
    class Factory {
      open(name: string, version?: number) {
        databases.set(name, version);
      }
      deleteDatabase(name: string) {
        databases.delete(name);
      }
      databases() {
        return Promise.resolve([...databases].map(([name, version]) => ({ name, version })));
      }
    }
    class Channel {
      constructor(name: string) {
        channels.push(name);
      }
    }
    const w = { location: { href }, IDBFactory: Factory, indexedDB: new Factory(), BroadcastChannel: Channel };
    Object.defineProperty(w, 'localStorage', { configurable: true, enumerable: true, get: () => local });
    Object.defineProperty(w, 'sessionStorage', { configurable: true, enumerable: true, get: () => session });
    return w as unknown as StorageWindow & { indexedDB: IDBFactory; BroadcastChannel: typeof BroadcastChannel };
  };
  const all = () => ({ local: { ...local }, session: { ...session }, databases: Object.fromEntries(databases), channels: [...channels] });
  return { open, all };
}
/** the window of a page after its first script */
const started = (b: ReturnType<typeof browser>, href: string) => {
  const w = b.open(href);
  keepStorageApart(w);
  return w;
};

describe('which site a page belongs to', () => {
  it.each([
    ['', null],
    ['?app=explore#s=pr-1/', null],
    ['ng/index.html', null],
    ['staging/', 'staging'],
    ['staging/index.html?app=explore#x/pr-1/', 'staging'],
    ['staging/index', 'staging'],
    ['staging/ng/index.html?embedded=1', 'staging'],
    ['staging//ng//index.html', 'staging'],
    ['%73taging/ng%2Findex.html', 'staging'],
    ['pr-12/', 'pr-12'],
    ['pr-12/ng/', 'pr-12'],
    // a server gives the nested site's page at these addresses, too (tried on GitHub Pages)
    ['pr-12/.%2F', 'pr-12'],
    ['pr-12/.%2f/', 'pr-12'],
    ['pr-12/x%2F..%2Findex.html', 'pr-12'],
    ['pr-12/ng%2F..%2F', 'pr-12'],
    ['pr-12/ng/x%2F..%2Findex.html', 'pr-12'],
    ['pr-12/index.html%2F..', 'pr-12'],
    ['pr-12%2F', 'pr-12'],
    ['%70r%2D%31%32/', 'pr-12'],
    ['x%2F..%2Fpr-12/', 'pr-12'],
    ['ng%2F..%2Fpr-12%2F', 'pr-12'],
    ['%FF/..%2Fpr-12/', 'pr-12'],
    // and at these the live site's page, with the scripts of the nested site
    ['pr-12/..%2F', 'pr-12'],
    ['pr-12/%2E%2E%2Findex.html', 'pr-12'],
    ['pr-12//..%2F', 'pr-12'],
    ['pr-12/x%2F..%2F..%2F', 'pr-12'],
    // encoded twice, "." and "/" are characters of a name; so is a backslash
    ['pr-12/%252E%252E%2F..%2F/', 'pr-12'],
    ['pr-12/x%5C..%2F..%2F/', 'pr-12'],
    ['%2570r-12/', null],
    // the live site at such an address
    ['.%2F', null],
    ['x%2F..%2Findex.html', null],
    ['ng/..%2F', null],
    ['..%2Fallineate/', null],
    // not a nested site: a file of that name, another name, or a name further up (a site served inside a folder of that name)
    ['staging', null],
    ['staging2/', null],
    ['pr-notes/', null],
    ['staging/allineate/', null],
    ['%E0%A4%A/', null],
  ])('%j is %j', (path, site) => {
    expect(nestedSite(LIVE + path)).toBe(site);
  });
  it('a build served by itself is not nested', () => {
    expect(nestedSite('http://localhost:8000/')).toBeNull();
    expect(nestedSite('http://localhost:8000/ng/index.html')).toBeNull();
  });
});

describe('what a page keeps in the browser', () => {
  it('on the live site nothing changes: the same objects, the same names', () => {
    const w = browser().open(LIVE),
      before = Object.getOwnPropertyDescriptors(w),
      { open } = w.IDBFactory!.prototype;
    expect(keepStorageApart(w)).toBeNull();
    expect(Object.getOwnPropertyDescriptors(w)).toEqual(before);
    expect(w.IDBFactory!.prototype.open).toBe(open);
  });

  it('the sandbox and each preview see their own entries only, and never change those of another site', async () => {
    const b = browser(),
      sites = [LIVE, `${LIVE}staging/`, `${LIVE}pr-1/`, `${LIVE}pr-12/`].map((href) => started(b, href));
    for (const [i, w] of sites.entries()) {
      for (const s of [w.localStorage, w.sessionStorage]) {
        expect(s.getItem('hw-reviewer')).toBeNull();
        s.setItem('hw-reviewer', `name ${i}`);
        s.setItem(`hw-review-note:${i}`, 'x');
      }
      w.indexedDB.open('allineate-reviews', i + 1);
      new w.BroadcastChannel('allineate-review');
    }
    const names = ['', 'staging/', 'pr-1/', 'pr-12/'];
    const kept = b.all();
    expect(kept.databases).toEqual(Object.fromEntries(names.map((n, i) => [`${n}allineate-reviews`, i + 1])));
    expect(kept.channels).toEqual(names.map((n) => `${n}allineate-review`));
    // a nested site lists, counts, changes and clears what is its own
    for (const [i, w] of sites.entries()) {
      if (!i) continue;
      const s = w.localStorage;
      expect(Object.keys(s).sort()).toEqual([`hw-review-note:${i}`, 'hw-reviewer']);
      expect([s.length, s.key(0), s.key(2), 'hw-reviewer' in s, 'staging/hw-reviewer' in s]).toEqual([2, 'hw-reviewer', null, true, false]);
      expect((await w.indexedDB.databases()).map((d) => d.name)).toEqual(['allineate-reviews']);
      s.removeItem('hw-reviewer');
      expect(s['hw-reviewer']).toBeUndefined();
      s.clear();
      expect(Object.keys(s)).toEqual([]);
      w.sessionStorage.clear();
      w.indexedDB.deleteDatabase('allineate-reviews');
    }
    // and the live site has what it had
    const own = { 'hw-reviewer': 'name 0', 'hw-review-note:0': 'x' };
    expect(b.all()).toMatchObject({ local: own, session: own });
    expect(Object.keys(b.all().local)).toHaveLength(2);
    expect(b.all().databases).toEqual({ 'allineate-reviews': 1 });
  });

  it('a browser that blocks storage refuses when it is used, as on the live site, not when the page starts', () => {
    const w = browser().open(`${LIVE}staging/`);
    const blocked = () => {
      throw new Error('blocked');
    };
    Object.defineProperty(w, 'localStorage', { configurable: true, get: blocked });
    expect(keepStorageApart(w)).toBe('staging');
    expect(() => w.localStorage).toThrow('blocked');
  });

  it('a page that cannot keep its storage apart does not start', () => {
    const w = browser().open(`${LIVE}staging/`);
    Object.defineProperty(w, 'sessionStorage', { configurable: true, value: new FakeStorage() });
    expect(() => keepStorageApart(w)).toThrow('sessionStorage cannot be kept apart');
  });
});

describe('the pages', () => {
  const ROOT = new URL('../../../', import.meta.url),
    read = (f: string) => fs.readFileSync(new URL(f, ROOT), 'utf8');

  it('the first script of the viewer page keeps its storage apart, before anything else runs', () => {
    const b = browser(),
      w = b.open(`${LIVE}staging/ng/index.html`),
      { location } = w;
    const u = Object.assign(new URL(location.href), { replace: () => undefined });
    Object.assign(w, {
      location: u,
      addEventListener: () => undefined,
      history: { state: null, replaceState: () => undefined },
      stop: () => undefined,
    });
    vm.runInNewContext(read('packages/app/site/ng-early.js'), {
      window: w,
      document: {},
      URL,
      URLSearchParams,
      location: u,
      history: {},
      Proxy,
      Object,
    });
    w.localStorage.setItem('k', 'v');
    expect(b.all().local).toEqual({ 'staging/k': 'v' });
  });

  it('start.js is the first script of index.html, and does so first', () => {
    expect(/<script[^>]*>/.exec(read('packages/app/site/index.html'))![0]).toBe('<script src="start.js">');
    const code = read('packages/app/src/front/start.ts').replace(/^(?:\/\/|import ).*$/gm, '');
    // only the check for https comes before (issue #405), and it touches no storage
    expect(code.trim()).toMatch(/^needSecureAddress\(window\);.*\n+const site = keepStorageApart\(window\);/);
    expect(read('packages/app/src/front/secure.ts')).not.toMatch(/storage|indexedDB|BroadcastChannel|cookie|caches/i);
  });

  // everything a page can keep in a browser that keepStorageApart does not cover, and every storage in a worker, where it does not run
  it('use no other kind of storage, and none in a worker', () => {
    const others = /\bcaches\b\s*[.[]|\bdocument\.cookie\b|\bcookieStore\b|\bnavigator\.storage\b|\bSharedWorker\b/;
    const any = new RegExp(`${others.source}|\\b(?:indexedDB|BroadcastChannel|localStorage|sessionStorage)\\b`);
    const code = (f: string) => read(f).replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, '');
    const files = (fs.readdirSync(new URL('packages/app/site/', ROOT), { recursive: true }) as string[]).filter(
      (f) => /\.m?js$/.test(f) && !/^(?:vendor|test)\//.test(f),
    );
    expect(files).toContain('shell.js');
    for (const f of files) expect(others.exec(code(`packages/app/site/${f}`))?.[0], f).toBeUndefined();
    // Web Locks are one for all sites at the address: only for unsaved work, whose ids are random (packages/app/src/drafts-pages.ts)
    expect(files.filter((f) => /\bnavigator\.locks\b/.test(code(`packages/app/site/${f}`))).sort()).toEqual(['share.js', 'start.js']);
    for (const f of ['sw.js', 'runtime-worker.js', 'reader-worker.js'])
      expect(any.exec(code(`packages/app/site/${f}`))?.[0], f).toBeUndefined();
  });
});
