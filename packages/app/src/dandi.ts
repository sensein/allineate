// The images of a public dandiset as a collection (issue #269): what a person may paste, the listing from the DANDI API, side files and
// the files' addresses in the archive's storage. Everything read from the archive is checked: ids, sizes and addresses have one form,
// texts are cut. `get` is injected, so tests need no network.
import {
  textUpTo,
  timeLimit,
  ZARR_BASE,
  zarrIdOf,
  type Collection,
  type CollectionItem,
  type FileRef,
  type PlaneInfo,
  type ResolvedItems,
} from '@allineate/core';
import { bidsProperties, IMAGE_PROPERTIES } from './bids.js';
import { decoded } from './pasted-link.js';
import { folderOf, inParts, ownPixel, SideFiles, together } from './side-files.js';

export const API = 'https://api.dandiarchive.org/api';
const BLOBS = 'https://dandiarchive.s3.amazonaws.com/blobs';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const IS_UUID = new RegExp(`^${UUID}$`);
/** `most`: the bytes that are read of a file of a dataset at most, whatever size the archive states for it */
export type Get = (url: string, signal?: AbortSignal, most?: number) => Promise<unknown>;

export class DandiError extends Error {}
const WAIT = [400, 1500];
async function jsonUpTo(r: Response, most: number): Promise<unknown> {
  const s = await textUpTo(r, most);
  if (s === null) throw new DandiError(`it is larger than ${+(most / 1e6).toPrecision(2)} MB`);
  try {
    return JSON.parse(s) as unknown;
  } catch {
    throw new DandiError('it is not JSON, or it is damaged');
  }
}
/** JSON from the API; a failure that may pass is tried again, and so is a request without an answer */
export const getJson: Get = async (url, signal, most) => {
  for (let t = 0; ; t++) {
    let why: string;
    const limit = timeLimit(signal);
    try {
      const r = await fetch(url, { headers: { accept: 'application/json' }, signal: limit.signal });
      if (r.ok) return await (most === undefined ? r.json() : jsonUpTo(r, most));
      if (r.status === 404) throw new DandiError('the archive does not have it');
      if (r.status === 401 || r.status === 403) throw new DandiError('it is not public (embargoed)');
      why = `HTTP ${r.status}`;
    } catch (e) {
      if (e instanceof DandiError || signal?.aborted) throw e;
      why = (e as Error).message;
    } finally {
      limit.done();
    }
    if (t >= WAIT.length) throw new DandiError(`the DANDI archive did not answer (${why}); try again`);
    await new Promise((r) => setTimeout(r, WAIT[t]));
  }
};

/** What a person may paste: a dandiset (with a folder or a file in it), or one asset. */
export type DandiTarget =
  { dandiset: string; version?: string; path?: string } | { asset: string; dandiset?: string; version?: string } | { zarr: string };
/** the longest path that is asked for, as an address */
const MOST_PATH = 4000;
/** a path as it is said in a message */
export const cutPath = (path: string): string => (path.length > 100 ? `${path.slice(0, 99)}…` : path);
/** a place inside a Zarr is the Zarr */
const inZarr = (path: string): string => path.replace(/(\.zarr)\/[^]*$/i, '$1');
/** `location` of an address of the archive's file browser: a plus is a plus (names of samples have them), and a Zarr is one image, not a folder */
function locationOf(query: string): string | undefined {
  const raw = /(?:^|[?&])location=([^&]*)/.exec(query)?.[1];
  if (!raw) return undefined;
  let at: string;
  try {
    at = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  return inZarr(at.replace(/^\/+/, ''));
}
/**
 * `000108`, `DANDI:000108/0.2.3`, `000108/<path>` (with or without a version before the path), pages and API addresses of the archive
 * (dandiset, file browser with `location`, asset), an asset id, or the address of a Zarr in the archive's storage, as Neuroglancer shows
 * it. Null when it is none of these.
 */
export function parseTarget(text: string): DandiTarget | null {
  const t = text.trim();
  // [^] and not `.`, which stops at a line end: a long text would be tried again and again
  let m = t.match(/^(?:dandi:|dandiset\s*)?(\d{6})(?:\/(draft|\d+\.\d+\.\d+))?(?:\/+([^]*))?$/i);
  if (m) return { dandiset: m[1]!, ...(m[2] ? { version: m[2].toLowerCase() } : {}), ...(m[3] ? { path: inZarr(m[3]) } : {}) };
  if (IS_UUID.test(t)) return { asset: t };
  const zarr = zarrIdOf(t.replace(/\/?$/, '/'));
  if (zarr) return { zarr };
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname;
  if (
    host === 'api.dandiarchive.org' ||
    host === 'dandiarchive.org' ||
    host === 'www.dandiarchive.org' ||
    host === 'gui.dandiarchive.org'
  ) {
    // the site keeps its route after #/ in older links
    const p = decoded(u.pathname + (u.hash.startsWith('#/') ? u.hash.slice(1) : ''));
    m = p.match(new RegExp(`/assets/(${UUID})`));
    const a = m?.[1];
    m = p.match(/\/dandisets?\/(\d{6})(?:\/(?:versions\/)?(draft|\d+\.\d+\.\d+))?/);
    const at = locationOf(u.search) ?? locationOf(u.hash);
    if (a) return { asset: a, ...(m ? { dandiset: m[1]!, ...(m[2] ? { version: m[2] } : {}) } : {}) };
    if (m) return { dandiset: m[1]!, ...(m[2] ? { version: m[2] } : {}), ...(at ? { path: at } : {}) };
  }
  if (host === 'identifiers.org' || host === 'doi.org') {
    m = u.pathname.match(/(?:dandi[:.])(\d{6})(?:\/(draft|\d+\.\d+\.\d+))?/i);
    if (m) return { dandiset: m[1]!, ...(m[2] ? { version: m[2] } : {}) };
  }
  return null;
}

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const str = (x: unknown, n = 500): string => (typeof x === 'string' ? x.slice(0, n) : '');
export interface DandisetInfo {
  id: string;
  version: string;
  title: string;
  license: string;
}
/** the dandiset in a version: the one asked for, else the latest published one, else the draft */
export async function dandisetInfo(id: string, version: string | undefined, get: Get = getJson): Promise<DandisetInfo> {
  const d = obj(await get(`${API}/dandisets/${id}/`));
  if (d.embargo_status !== undefined && d.embargo_status !== 'OPEN')
    throw new DandiError(`dandiset ${id} is embargoed: only public data can be opened`);
  const latest = obj(d.most_recent_published_version ?? d.draft_version);
  const v = version ?? (str(latest.version, 40) || 'draft');
  if (!/^(draft|\d+\.\d+\.\d+)$/.test(v)) throw new DandiError('the archive gave a version this page does not understand');
  const meta = obj(await get(`${API}/dandisets/${id}/versions/${v}/`));
  const license = (Array.isArray(meta.license) ? meta.license : []).map((l) => str(l, 60).replace(/^spdx:/, '')).join(', ');
  return { id, version: v, title: str(meta.name, 300) || str(latest.name, 300) || `Dandiset ${id}`, license };
}

const IMAGE = /\.(tiff?|btf|png|jpe?g|zarr)$/i;
/** the archive's search takes one pattern at a time (capital letters or not) */
const GLOBS = ['*.tif', '*.tiff', '*.btf', '*.jpg', '*.jpeg', '*.png', '*.zarr'];
export const LIST_LIMIT = 20000;
const PAGE = 500;

interface Row {
  asset: string;
  /** one of these: the id of the file's content, or of the Zarr */
  blob?: string;
  zarr?: string;
  path: string;
  /** 0: not stated */
  size: number;
  date: string;
}
/**
 * One asset of a list. DANDI computes size and checksum of a Zarr in a background task after the upload; its files can be read all the time.
 * So whether an image opens never depends on them, only on whether its files can be read.
 */
function row(x: unknown): Row | null {
  const a = obj(x);
  const [asset, blob, zarr, path] = [str(a.asset_id, 40), str(a.blob, 40), str(a.zarr, 40), str(a.path, 1000)];
  if (!IS_UUID.test(asset) || !IS_UUID.test(zarr || blob) || !path) return null;
  const size = Number.isSafeInteger(a.size) && (a.size as number) > 0 ? (a.size as number) : 0;
  return { asset, ...(zarr ? { zarr } : { blob }), path, size, date: str(a.modified ?? a.created, 40).slice(0, 10) };
}
export const blobUrl = (blob: string): string => `${BLOBS}/${blob.slice(0, 3)}/${blob.slice(3, 6)}/${blob}`;
const item = (r: Row): DandiItem => ({
  id: r.asset,
  kind: r.zarr ? 'zarr' : 'file',
  name: r.path.slice(r.path.lastIndexOf('/') + 1),
  path: r.path,
  props: { ...bidsProperties(r.path), ...(r.size ? { size: r.size } : {}), ...(r.date ? { date: r.date } : {}) },
  url: r.zarr ? `${ZARR_BASE}${r.zarr}/` : blobUrl(r.blob!),
  size: r.size,
});
export interface DandiItem extends CollectionItem {
  url: string;
  /** bytes; 0 when the archive does not state it */
  size: number;
}

/** one asset by its id, with its content's digest: the archive's checksum, else the id of the content */
export async function assetOf(id: string, get: Get = getJson, signal?: AbortSignal): Promise<{ item: DandiItem; digest: string }> {
  if (!IS_UUID.test(id)) throw new DandiError('not an asset id');
  const a = obj(await get(`${API}/assets/${id}/info/`, signal));
  const r = row(a);
  if (!r) throw new DandiError('the archive describes this asset in a way this page does not understand');
  const said = obj(obj(a.metadata).digest);
  if (r.zarr) {
    // the checksum of all files of the Zarr: an image whose content changed is another one
    const sum = str(said['dandi:dandi-zarr-checksum'], 100);
    return { item: item(r), digest: /^[0-9a-f]{32}-\d{1,9}--\d{1,16}$/.test(sum) ? `dandi-zarr:${sum}` : `dandi-zarr-id:${r.zarr}` };
  }
  const etag = str(said['dandi:dandi-etag'], 80);
  return { item: item(r), digest: /^[0-9a-f]{32}-\d{1,6}$/.test(etag) ? `dandi-etag:${etag}` : `dandi-blob:${r.blob!}` };
}

const ADDRESS = new RegExp(`^(?:${BLOBS}/[0-9a-f]{3}/[0-9a-f]{3}/${UUID}|${ZARR_BASE}${UUID}/)$`);
export interface Listed {
  path: string;
  asset: string;
  url: string;
  size: number;
}
const FOLDER_PAGES = 20;
/** the files directly in a folder of a dandiset (`''`: its top), at most 20,000 */
export async function folderFiles(dandiset: string, version: string, folder: string, get: Get, signal?: AbortSignal): Promise<Listed[]> {
  const out: Listed[] = [];
  for (let page = 1; page <= FOLDER_PAGES; page++) {
    const q = new URLSearchParams({ path_prefix: folder, page: String(page), page_size: '1000' });
    const r = obj(await get(`${API}/dandisets/${dandiset}/versions/${version}/assets/paths/?${q}`, signal));
    for (const x of Array.isArray(r.results) ? r.results : []) {
      const a = obj(obj(x).asset);
      const [path, asset, url, size] = [str(obj(x).path, 1000), str(a.asset_id, 40), str(a.url, 300), obj(x).aggregate_size];
      if (folderOf(path) === folder && IS_UUID.test(asset) && ADDRESS.test(url)) out.push({ path, asset, url, size: Number(size) || 0 });
    }
    if (!r.next) break;
  }
  return out;
}

export class DandiCollection implements Collection {
  readonly id: string;
  readonly title: string;
  readonly from: { kind: 'dandi'; dandiset: string; version: string };
  readonly properties = IMAGE_PROPERTIES;
  private readonly side: SideFiles<Listed>;
  constructor(
    readonly info: DandisetInfo,
    /** only what is under this folder, or this file */
    readonly under = '',
    private readonly get: Get = getJson,
    private readonly makeThumbnail: (item: DandiItem, px: number) => Promise<Blob | null> = async () => null,
  ) {
    this.id = `dandi:${info.id}/${info.version}`;
    this.title = info.title;
    this.from = { kind: 'dandi', dandiset: info.id, version: info.version };
    this.side = new SideFiles(
      (folder, signal) => folderFiles(info.id, info.version, folder, get, signal),
      (f, signal) => get(f.url, signal),
    );
  }
  private url(glob: string, page: number): string {
    const q = new URLSearchParams({
      glob: this.under ? `${this.under.replace(/[*?]/g, '')}${glob}` : glob,
      page: String(page),
      page_size: String(PAGE),
      order: 'path',
    });
    return `${API}/dandisets/${this.info.id}/versions/${this.info.version}/assets/?${q}`;
  }
  /** the scene files (scene.ts) of the dandiset, as far as their names say it */
  async scenes(signal?: AbortSignal): Promise<DandiItem[]> {
    const r = obj(await this.get(this.url('*scene.json', 1), signal));
    return (Array.isArray(r.results) ? r.results : [])
      .map(row)
      .filter((x): x is Row => !!x?.blob && /scene\.json$/i.test(x.path))
      .map(item);
  }
  async *items(signal?: AbortSignal): AsyncGenerator<{ items: DandiItem[]; total?: number }> {
    const seen = new Set<string>();
    let total = 0;
    if (IMAGE.test(this.under)) {
      const q = new URLSearchParams({ path: this.under, page_size: '50' });
      const r = obj(await this.get(`${API}/dandisets/${this.info.id}/versions/${this.info.version}/assets/?${q}`, signal));
      const one = (Array.isArray(r.results) ? r.results : []).map(row).filter((x): x is Row => x?.path === this.under);
      yield { items: one.map(item), total: one.length };
      return;
    }
    for (const g of GLOBS)
      for (let page = 1; seen.size < LIST_LIMIT; page++) {
        const r = obj(await this.get(this.url(g, page), signal));
        if (page === 1) total += typeof r.count === 'number' ? r.count : 0;
        const rows = (Array.isArray(r.results) ? r.results : [])
          .map(row)
          .filter((x): x is Row => !!x && IMAGE.test(x.path) && !seen.has(x.asset));
        for (const x of rows) seen.add(x.asset);
        if (rows.length || !r.next) yield { items: rows.map(item), total: Math.min(total, LIST_LIMIT) };
        if (!r.next) break;
      }
  }
  thumbnail(i: CollectionItem, px: number): Promise<Blob | null> {
    return this.makeThumbnail(i as DandiItem, px);
  }
  async resolve(items: readonly CollectionItem[], signal?: AbortSignal): Promise<ResolvedItems> {
    const got = await inParts(items, 6, (i) => assetOf(i.id, this.get, signal));
    // without them the panel asks, and says that they could not be read
    const side = await this.side.ofAll(
      got.map((g) => g.item.path),
      signal,
    );
    const files: FileRef[] = got.map(({ item: g, digest }) => ({
      name: g.name,
      size: g.size,
      digest,
      url: g.url,
      dandi: { dandiset: this.info.id, version: this.info.version, asset: g.id, path: g.path },
    }));
    const planes = got.map(({ item: g }, k): PlaneInfo => {
      const contrast = str(g.props.contrast ?? side[k]?.contrast ?? '', 80);
      const section = str(g.props.sample ?? '', 80);
      return {
        name: g.name,
        ...(section ? { section, from: 'stated' as const } : {}),
        ...(contrast ? { contrast } : {}),
        ...ownPixel(side[k]),
      };
    });
    return { files, planes, ...together(side) };
  }
}

/** The asset of a Zarr of the archive, known by the id in its address. */
export async function assetOfZarr(id: string, get: Get): Promise<{ asset: string; dandiset: string; version: string }> {
  const z = obj(await get(`${API}/zarr/${id}/`));
  const [dandiset, path] = [str(z.dandiset, 10), str(z.name, 1000)];
  if (!/^\d{6}$/.test(dandiset) || !path) throw new DandiError('the archive does not say where this Zarr belongs');
  // the published version may not have it yet
  for (const version of [undefined, 'draft']) {
    const c = new DandiCollection(await dandisetInfo(dandiset, version, get), path, get);
    for await (const p of c.items())
      for (const i of p.items) if (zarrIdOf(i.url) === id) return { asset: i.id, dandiset, version: c.info.version };
  }
  throw new DandiError(`dandiset ${dandiset} does not list this Zarr any more`);
}
/**
 * The files of the images that a scene file names (scene.ts), as far as the dandiset has them; `leave` is told of the others, and why.
 * `listed`: what is known of the dandiset already, by the id of the Zarr.
 */
export async function filesOfScene(
  images: readonly { zarr: string; name: string }[],
  c: DandiCollection,
  listed: ReadonlyMap<string, DandiItem>,
  get: Get,
  leave: (name: string, why: string) => void,
  signal?: AbortSignal,
): Promise<FileRef[]> {
  const why: string[] = [];
  const found = await inParts(images, 6, async ({ zarr }, i) => {
    try {
      let item = listed.get(zarr);
      if (!item) {
        const t = await assetOfZarr(zarr, get);
        // only images of this dataset: a file of it may name any other
        if (t.dandiset !== c.info.id) throw new DandiError(`its image is not in dandiset ${c.info.id}`);
        item = (await assetOf(t.asset, get, signal)).item;
      }
      return (await c.resolve([item], signal)).files;
    } catch (e) {
      if (signal?.aborted) throw e;
      why[i] = (e as Error).message;
      return [];
    }
  });
  why.forEach((t, i) => leave(images[i]!.name, t));
  return found.flat();
}
/** The collection a target names, and the one image when it names one (without a collection for a bare asset id: then no side file is known). */
export async function openTarget(
  t: DandiTarget,
  get: Get = getJson,
  thumb?: ConstructorParameters<typeof DandiCollection>[3],
): Promise<{ collection: DandiCollection | null; item?: DandiItem }> {
  if ('zarr' in t) return openTarget(await assetOfZarr(t.zarr, get), get, thumb);
  if ('asset' in t) {
    const { item: one } = await assetOf(t.asset, get);
    return {
      collection: t.dandiset ? new DandiCollection(await dandisetInfo(t.dandiset, t.version, get), '', get, thumb) : null,
      item: one,
    };
  }
  // the server refuses such an address, which would read as an archive that does not answer
  if (new URLSearchParams({ path: t.path ?? '' }).toString().length > MOST_PATH)
    throw new DandiError('this path is too long for the archive');
  const collection = new DandiCollection(await dandisetInfo(t.dandiset, t.version, get), t.path ?? '', get, thumb);
  if (!t.path || !IMAGE.test(t.path)) return { collection };
  for await (const p of collection.items()) if (p.items[0]) return { collection, item: p.items[0] };
  throw new DandiError(`dandiset ${t.dandiset} has no file ${cutPath(t.path)}`);
}
