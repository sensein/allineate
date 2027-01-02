// The files of the datasets whose slabs the page puts together from strips, found by their paths. DANDI keeps a manifest of each dandiset on
// its storage (dandisets/<id>/<version>/assets.jsonld) with the path and the address of every file, so the site keeps no list of its own,
// and a file that was replaced is found where it lies now. How a path reads is said by the dataset's file (datasets/<id>.json,
// `features.tiles.path`), not here.
//
// The API is asked once per dataset when it last changed. A manifest written since then is used as it is. An older one is used too, and the
// API is then asked by a pattern for the paths of the slab that is opened, and only those. When the API does not answer, the manifest is
// used, and the page says how old it is. The browser keeps a small parsed copy, so a manifest is read again only after it changed.
//
// The manifest is data from outside: its size, the number of its items, and the form of each path and id are checked. No address is taken
// from it, only the id in one.
//
// Built into packages/app/site/dandi-files.js. One per page: the viewer's page borrows that of the page around it.
import { textUpTo, timeLimit } from '@allineate/core';
import { API } from './dandi.js';

const BUCKET = 'https://dandiarchive.s3.amazonaws.com';
export const manifestUrl = (dandiset: string, version: string): string => `${BUCKET}/dandisets/${dandiset}/${version}/assets.jsonld`;
/** of a manifest: the bytes and the items that are read at most (000108: 11 MB, 8,700 items) */
/** how long the browser's copy is waited for */
const STORE_WAIT = 1000;
export const MANIFEST_MOST = 64e6;
export const ITEMS_MOST = 200_000;
const PATH_MOST = 1000;
/** how long the API is waited for, and how long a manifest may send nothing */
const API_WAIT = 4000;
const MANIFEST_WAIT = 60_000;
/** pages of 100 of one slab, asked of the API */
const PIECE_PAGES = 10;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const IS_UUID = new RegExp(`^${UUID}$`);
const ZARR = new RegExp(`/zarr/(${UUID})/?$`);
const BLOB = new RegExp(`/blobs/[0-9a-f]{3}/[0-9a-f]{3}/(${UUID})$`);
const FIELDS = ['sub', 'session', 'sample', 'stain', 'chunk'] as const;

export interface Strip {
  zarr: string;
  sub: string;
  session: string;
  sample: string;
  stain: string;
  chunk: number;
}
/** a dataset whose images are strips of slabs, as its file says it */
export interface Tiled {
  dandiset: string;
  version: string;
  /** which files are images, and which describe them */
  files: RegExp;
  sides: RegExp | null;
  /** the path of a strip, with its parts as named groups */
  path: RegExp;
  template: string;
}
/** a file of the manifest: path, id of the Zarr or of the content, size, and 1 for a Zarr */
export type Entry = [string, string, number, 0 | 1];
export interface Listed {
  path: string;
  zarr: string | null;
  blob: string | null;
  size: number;
}

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** a pattern of the archive's search: `*` is any text, a slash too */
const globRe = (glob: string): RegExp => new RegExp(`^${glob.split('*').map(escaped).join('.*')}$`);
/** `{sub}`, `{session}`, `{sample}`, `{stain}`, `{chunk}` are the parts of a strip's name; `*` is any text within a folder or file name */
export function pathRe(template: string): RegExp {
  const seen = new Set<string>();
  const re = template.split(/(\{[a-z]+\}|\*)/).map((t) => {
    if (t === '*') return '[^/]*';
    const name = /^\{([a-z]+)\}$/.exec(t)?.[1];
    if (!name) return escaped(t);
    if (!(FIELDS as readonly string[]).includes(name)) throw new Error(`unknown part {${name}} in a path of strips`);
    if (seen.has(name)) return `\\k<${name}>`;
    seen.add(name);
    // lazy, as the next text of the path ends it: a name of a sample may have underscores
    return `(?<${name}>${name === 'chunk' ? '\\d{1,6}' : '\\w+?'})`;
  });
  const missing = FIELDS.filter((f) => !seen.has(f));
  if (missing.length) throw new Error(`a path of strips lacks {${missing.join('}, {')}}`);
  return new RegExp(`^${re.join('')}$`);
}

/** the datasets of the site's list (collections/index.json) whose slabs are made of strips */
export function tiledDatasets(list: unknown): Tiled[] {
  const all = obj(list).datasets;
  if (!Array.isArray(all)) throw new Error('the list of datasets of the site cannot be read');
  return all.flatMap((d) => {
    const template = obj(obj(obj(d).features).tiles).path;
    const { dandiset, version, files, sides } = obj(obj(d).listing);
    if (typeof template !== 'string' || typeof files !== 'string') return [];
    if (typeof dandiset !== 'string' || !/^\d{6}$/.test(dandiset)) return [];
    if (typeof version !== 'string' || !/^(draft|\d+\.\d+\.\d+)$/.test(version)) return [];
    const side = typeof sides === 'string' ? globRe(sides) : null;
    return [{ dandiset, version, files: globRe(files), sides: side, path: pathRe(template), template }];
  });
}

const goodPath = (p: unknown): p is string =>
  // eslint-disable-next-line no-control-regex
  typeof p === 'string' && p.length > 0 && p.length <= PATH_MOST && !/[\u0000-\u001f\u007f]/.test(p);

/** The files of a manifest that the page needs: every Zarr, and the files that describe images. Items of another form are left out. */
export function parseManifest(items: unknown, at: Pick<Tiled, 'sides'>): Entry[] {
  if (!Array.isArray(items)) throw new Error('it is not a list');
  if (items.length > ITEMS_MOST) throw new Error(`it has more than ${ITEMS_MOST} items`);
  const out: Entry[] = [];
  for (const x of items) {
    const a = obj(x);
    if (!goodPath(a.path) || !Array.isArray(a.contentUrl)) continue;
    const zarr = a.encodingFormat === 'application/x-zarr';
    if (!zarr && !at.sides?.test(a.path)) continue;
    const id = a.contentUrl.map((u) => (typeof u === 'string' && u.length < 500 ? (zarr ? ZARR : BLOB).exec(u)?.[1] : null)).find(Boolean);
    const size = Number.isSafeInteger(a.contentSize) && (a.contentSize as number) > 0 ? (a.contentSize as number) : 0;
    if (id) out.push([a.path, id, size, zarr ? 1 : 0]);
  }
  return out;
}

/** files that are not at their main path: kept sources, and what was computed from them */
const ASIDE = /^(sourcedata|derivatives)\//;
/** where the archive keeps the file that was at a path before it was converted */
const KEPT = /^sourcedata\/[^/]+\//;

function stripOf(path: string, zarr: string, at: Tiled): Strip | null {
  const g = at.files.test(path) ? at.path.exec(path)?.groups : undefined;
  return g ? { zarr, sub: g.sub!, session: g.session!, sample: g.sample!, stain: g.stain!, chunk: Number(g.chunk) } : null;
}
const cmp = <T>(a: T, b: T): number => (a < b ? -1 : a > b ? 1 : 0);
/** the order of the strips: stain, sample, acquisition, strip */
const order = (a: Strip, b: Strip): number =>
  cmp(a.stain, b.stain) || cmp(a.sample, b.sample) || cmp(a.session, b.session) || a.chunk - b.chunk;

/** the strips of a manifest at their main path, and those that were there before */
export function stripsOf(entries: readonly Entry[], at: Tiled): { strips: Strip[]; former: Strip[] } {
  const strips: Strip[] = [];
  const former: Strip[] = [];
  for (const [path, id, , zarr] of [...entries].sort((a, b) => cmp(a[0], b[0]))) {
    if (!zarr) continue;
    const kept = KEPT.exec(path)?.[0];
    const s = kept ? stripOf(path.slice(kept.length), id, at) : ASIDE.test(path) ? null : stripOf(path, id, at);
    if (s) (kept ? former : strips).push(s);
  }
  return { strips: strips.sort(order), former: former.sort(order) };
}

/** what the browser keeps of a manifest */
/** the version of what parseManifest keeps: raise it when its rules change, so that a copy made by other rules is not used */
export const PARSER = 2;
export interface Kept {
  v: typeof PARSER;
  etag: string | null;
  /** when the archive wrote it (ms); 0 when it did not say */
  written: number;
  entries: Entry[];
}

/** the browser's copy of a manifest, or null when it is not one by the rules for a manifest: it is data from outside, too */
export function keptCopy(x: unknown, at: Pick<Tiled, 'sides'>): Kept | null {
  const k = obj(x);
  if (k.v !== PARSER || !(k.etag === null || typeof k.etag === 'string') || !Number.isFinite(k.written)) return null;
  if (!Array.isArray(k.entries) || k.entries.length > ITEMS_MOST) return null;
  const good = k.entries.every((e: unknown) => {
    if (!Array.isArray(e) || e.length !== 4) return false;
    const [path, id, size, zarr] = e as unknown[];
    if (!goodPath(path) || typeof id !== 'string' || !IS_UUID.test(id) || !Number.isSafeInteger(size)) return false;
    return zarr === 1 || (zarr === 0 && !!at.sides?.test(path));
  });
  return good ? (k as unknown as Kept) : null;
}
export interface Store {
  get(key: string): Promise<Kept | null>;
  put(key: string, value: Kept): Promise<void>;
}
/** IndexedDB; a browser that keeps nothing reads the manifest again */
export const browserStore = (): Store => {
  const run = async <T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await new Promise<IDBDatabase>((ok, no) => {
      const r = indexedDB.open('allineate-files', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('manifest');
      r.onsuccess = () => ok(r.result);
      r.onerror = r.onblocked = () => no(r.error ?? new Error('blocked'));
    });
    try {
      return await new Promise<T>((ok, no) => {
        const t = db.transaction('manifest', mode);
        const r = f(t.objectStore('manifest'));
        t.oncomplete = () => ok(r.result);
        t.onabort = t.onerror = () => no(t.error ?? new Error('not kept'));
      });
    } finally {
      db.close();
    }
  };
  return {
    get: async (key) => {
      const k = obj(await run('readonly', (s) => s.get(key)));
      return Array.isArray(k.entries) ? (k as unknown as Kept) : null; // checked where it is used (keptCopy)
    },
    put: async (key, value) => void (await run('readwrite', (s) => s.put(value, key))),
  };
};

/** a time as it is said on the page */
const day = (ms: number): string => (ms ? `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'an unknown time');

export class ListError extends Error {}

interface Dataset {
  at: Tiled;
  written: number;
  /** the manifest is older than the last change of the dataset: the API is asked for each slab */
  stale: boolean;
  entries: Entry[];
  strips: Strip[];
  former: Strip[];
}

export interface FilesOptions {
  /** ask the API when the dataset last changed (the viewer's page may not: its policy keeps it from the API) */
  ask: boolean;
  fetch?: typeof fetch;
  store?: Store;
}

/**
 * The strips of the datasets. `strips`, `former`, `zarrs`, and `stains` are empty until `load()`, stay the same objects, and change in
 * place, so that what holds one sees what the page learns later.
 */
export class Files {
  /** at their main path */
  readonly strips: Strip[] = [];
  /** replaced by a converted file, and kept in sourcedata/: a link made before still opens them */
  readonly former: Strip[] = [];
  /** every Zarr of the manifests: what a link, a project file, or a run may name */
  readonly zarrs = new Set<string>();
  readonly stains = new Set<string>();
  /** what the person should know about the list; '' when there is nothing */
  note = '';
  /** the part of it that is said over the image: files there may not be the latest. That only the API is silent is said in the lists and the status */
  over = '';
  /** somebody has asked for the list */
  started = false;
  /** the lists are read */
  stripsRead = false;
  private sets: Dataset[] = [];
  private loading: Promise<this> | null = null;
  private tiled: Promise<Tiled[]> | null = null;
  private readonly pieces = new Map<string, Promise<void>>();
  private byId = new Map<string, Strip>();
  private readonly watchers: ((reading: Promise<this>) => void)[] = [];
  private failed: Promise<this> | null = null;
  /** when each dataset last changed: asked once for each page */
  private readonly dates = new Map<string, Promise<number | null>>();

  constructor(
    /** the address of the site, where collections/index.json is */
    private readonly site: string,
    private readonly o: FilesOptions,
  ) {}

  private get(url: string, init: RequestInit): Promise<Response> {
    return (this.o.fetch ?? fetch)(url, { credentials: 'omit', referrerPolicy: 'no-referrer', ...init });
  }
  private datasets(): Promise<Tiled[]> {
    this.tiled ??= (async () => {
      const r = await (this.o.fetch ?? fetch)(new URL('collections/index.json', this.site).href);
      if (!r.ok) throw new Error(`the list of datasets of the site: HTTP ${r.status}`);
      return tiledDatasets(await r.json());
    })();
    this.tiled.catch(() => (this.tiled = null));
    return this.tiled;
  }
  /** is this a dandiset whose slabs are made of strips? */
  async has(dandiset: string): Promise<boolean> {
    return (await this.datasets().catch(() => [])).some((d) => d.dandiset === dandiset);
  }

  /** `then` gets each read of the lists, one that is under way or has failed too: a part of the page that must not start it itself */
  whenRead(then: (reading: Promise<this>) => void): void {
    this.watchers.push(then);
    const last = this.loading ?? this.failed;
    if (last) then(last);
  }

  /** Read the lists once. A failure may be tried again. */
  load(): Promise<this> {
    this.started = true;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      this.sets = await Promise.all((await this.datasets()).map((at) => this.read(at)));
      this.join();
      this.stripsRead = true;
      return this;
    })().catch((e: unknown) => {
      this.failed = this.loading;
      this.loading = null;
      throw e instanceof ListError ? e : new ListError((e as Error).message);
    });
    for (const then of this.watchers) then(this.loading);
    return this.loading;
  }

  /** when the dataset last changed (ms), or null when the API does not say */
  private async changed(dandiset: string): Promise<number | null> {
    const limit = timeLimit(undefined, API_WAIT);
    try {
      const r = await this.get(`${API}/dandisets/${dandiset}/`, { headers: { accept: 'application/json' }, signal: limit.signal });
      const t = r.ok ? Date.parse(String(obj(obj(await r.json()).draft_version).modified)) : NaN;
      return Number.isFinite(t) ? t : null;
    } catch {
      return null;
    } finally {
      limit.done();
    }
  }

  private async manifest(at: Tiled, kept: Kept | null): Promise<Kept> {
    const limit = timeLimit(undefined, MANIFEST_WAIT);
    try {
      const r = await this.get(manifestUrl(at.dandiset, at.version), {
        ...(kept?.etag ? { headers: { 'if-none-match': kept.etag } } : {}),
        signal: limit.signal,
      });
      if (r.status === 304 && kept) return kept;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      limit.again();
      const text = await textUpTo(r, MANIFEST_MOST);
      if (text === null) throw new Error(`it is larger than ${MANIFEST_MOST / 1e6} MB`);
      let items: unknown;
      try {
        items = JSON.parse(text);
      } catch {
        throw new Error('it is not JSON, or it is damaged');
      }
      const written = Date.parse(r.headers.get('last-modified') ?? '') || 0;
      return { v: PARSER, etag: r.headers.get('etag'), written, entries: parseManifest(items, at) };
    } finally {
      limit.done();
    }
  }

  private async read(at: Tiled): Promise<Dataset> {
    const key = `${at.dandiset}/${at.version}`;
    const store = this.o.store;
    if (this.o.ask && !this.dates.has(at.dandiset)) this.dates.set(at.dandiset, this.changed(at.dandiset));
    const changed = this.dates.get(at.dandiset) ?? Promise.resolve(null);
    // the browser's copy saves the download, and is not waited for: a store that answers late must not hold up the page
    const late = new Promise<null>((r) => setTimeout(r, STORE_WAIT, null));
    const kept = store ? keptCopy(await Promise.race([store.get(key).catch(() => null), late]), at) : null;
    let m: Kept;
    let failed = '';
    try {
      m = await this.manifest(at, kept);
      if (m !== kept) await store?.put(key, m).catch(() => {});
    } catch (e) {
      if (!kept) throw new ListError(`DANDI's list of the files of dandiset ${at.dandiset} could not be read: ${(e as Error).message}`);
      m = kept;
      failed = (e as Error).message;
    }
    const last = await changed;
    // the archive gives the time of a file to the second
    const stale = last !== null && m.written < Math.floor(last / 1000) * 1000;
    if (failed)
      this.say(`DANDI's list of files could not be read (${failed}): the one that this browser kept is used, of ${day(m.written)}.`);
    else if (this.o.ask && last === null)
      this.say(`DANDI's API did not answer, so the list of files is the one that DANDI wrote on ${day(m.written)}.`, false);
    return { at, written: m.written, stale, entries: m.entries, ...stripsOf(m.entries, at) };
  }

  private say(text: string, over = true): void {
    if (over && !this.over.includes(text)) this.over = [this.over, text].filter(Boolean).join(' ');
    if (!this.note.includes(text)) this.note = [this.note, text].filter(Boolean).join(' ');
  }

  /** the lists of the page, from those of the datasets, in the same arrays and sets */
  private join(): void {
    this.strips.length = 0;
    this.former.length = 0;
    for (const d of this.sets) {
      for (const s of d.strips) this.strips.push(s);
      for (const s of d.former) this.former.push(s);
      for (const [, id, , zarr] of d.entries) if (zarr) this.zarrs.add(id);
      for (const s of d.strips) this.zarrs.add(s.zarr);
    }
    this.strips.sort(order);
    this.byId = new Map([...this.former, ...this.strips].map((s) => [s.zarr, s]));
    this.stains.clear();
    for (const s of this.byId.values()) this.stains.add(s.stain);
  }

  /** the strip of an id, a replaced one too */
  find(id: string): Strip | undefined {
    return this.byId.get(id);
  }
  /** all strips, the replaced ones last: what names an image */
  rows(): Strip[] {
    return [...this.strips, ...this.former];
  }
  private of(dandiset: string): Dataset | undefined {
    return this.sets.find((d) => d.at.dandiset === dandiset);
  }
  stripsOfDataset(dandiset: string): Strip[] {
    return this.of(dandiset)?.strips ?? [];
  }
  /** the images and side files of a dandiset at their main paths */
  files(dandiset: string): Listed[] {
    const d = this.of(dandiset);
    if (!d) return [];
    return d.entries
      .filter(([path]) => !ASIDE.test(path) && (d.at.files.test(path) || !!d.at.sides?.test(path)))
      .map(([path, id, size, zarr]) => ({ path, zarr: zarr ? id : null, blob: zarr ? null : id, size }));
  }
  /** when the archive wrote the list of a dandiset (ms), 0 when not known */
  written(dandiset: string): number {
    return this.of(dandiset)?.written ?? 0;
  }
  /** whether a list is older than its dataset */
  get stale(): boolean {
    return this.sets.some((d) => d.stale);
  }

  /** Before a slab opens: where the manifest is older than the dataset, ask the API for the strips of this slab. */
  async piece(sub: string, sample: string): Promise<void> {
    if (!/^\w+$/.test(sub) || !/^\w+$/.test(sample)) return;
    const stale = this.sets.filter((d) => d.stale);
    const have = stale.filter((d) => d.strips.some((s) => s.sub === sub && s.sample === sample));
    for (const d of have.length ? have : stale) {
      const key = `${d.at.dandiset}/${sub}/${sample}`;
      let p = this.pieces.get(key);
      if (!p) {
        this.pieces.set(key, (p = this.ask(d, sub, sample)));
        p.catch(() => this.pieces.delete(key));
      }
      await p.catch((e: unknown) =>
        this.say(
          `DANDI's API could not be asked for this slab (${(e as Error).message}). Its files are those of ${day(d.written)}, ` +
            'and some may have been replaced since.',
        ),
      );
    }
  }
  private async ask(d: Dataset, sub: string, sample: string): Promise<void> {
    const glob = d.at.template
      .replace(/\{sub\}/g, sub)
      .replace(/\{sample\}/g, sample)
      .replace(/\{[a-z]+\}/g, '*')
      .replace(/\*+/g, '*');
    const list = `${API}/dandisets/${d.at.dandiset}/versions/${d.at.version}/assets/`;
    let url: string | null = `${list}?${new URLSearchParams({ glob, page_size: '100' })}`;
    const found: Strip[] = [];
    for (let page = 0; url; page++) {
      if (page >= PIECE_PAGES) throw new Error('the answer is too long');
      const limit = timeLimit(undefined, API_WAIT);
      try {
        const r: Response = await this.get(url, { headers: { accept: 'application/json' }, signal: limit.signal });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const body = obj(await r.json());
        for (const x of Array.isArray(body.results) ? body.results : []) {
          const { path, zarr } = obj(x);
          if (!goodPath(path) || ASIDE.test(path) || typeof zarr !== 'string' || !IS_UUID.test(zarr)) continue;
          const s = stripOf(path, zarr, d.at);
          if (s && s.sub === sub && s.sample === sample) found.push(s);
        }
        url = typeof body.next === 'string' && body.next.startsWith(`${list}?`) ? body.next : null;
      } finally {
        limit.done();
      }
    }
    // an empty answer says nothing that can be used: the list stays
    if (!found.length) return;
    const here = (s: Strip) => s.sub === sub && s.sample === sample;
    const now = new Set(found.map((s) => s.zarr));
    d.former = [...d.former, ...d.strips.filter((s) => here(s) && !now.has(s.zarr))];
    d.strips = [...d.strips.filter((s) => !here(s)), ...found].sort(order);
    this.join();
  }
}

/** The one list of this page. The viewer's page inside it takes that of the page around it, so that nothing is asked twice. */
export function siteFiles(site: string, ask = true): Files {
  const g = globalThis as { __siteFiles?: Files; parent?: unknown };
  try {
    const up = g.parent && g.parent !== g ? (g.parent as typeof g).__siteFiles : undefined;
    if (up) return up;
  } catch {
    /* a page of another origin around this one */
  }
  return (g.__siteFiles ??= new Files(site, { ask, store: typeof indexedDB === 'undefined' ? undefined : browserStore() }));
}
