// The images of a public dandiset as a collection (issue #269): what a person may paste, the listing from the DANDI API, side files and
// the files' addresses in the archive's storage. Everything read from the archive is checked: ids, sizes and addresses have one form,
// texts are cut. `get` is injected, so tests need no network.
import { type Collection, type CollectionItem, type FileRef, type PlaneInfo, type ResolvedItems } from '@hwseg/core';
import { bidsProperties, IMAGE_PROPERTIES, inheritedFrom, sideFile } from './bids.js';

export const API = 'https://api.dandiarchive.org/api';
const BLOBS = 'https://dandiarchive.s3.amazonaws.com/blobs';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const IS_UUID = new RegExp(`^${UUID}$`);
export type Get = (url: string, signal?: AbortSignal) => Promise<unknown>;

export class DandiError extends Error {}
const WAIT = [400, 1500];
/** JSON from the API; a failure that may pass is tried again */
export const getJson: Get = async (url, signal) => {
  for (let t = 0; ; t++) {
    let why: string;
    try {
      const r = await fetch(url, { headers: { accept: 'application/json' }, ...(signal ? { signal } : {}) });
      if (r.ok) return await r.json();
      if (r.status === 404) throw new DandiError('the archive does not have it');
      if (r.status === 401 || r.status === 403) throw new DandiError('it is not public (embargoed)');
      why = `HTTP ${r.status}`;
    } catch (e) {
      if (e instanceof DandiError || signal?.aborted) throw e;
      why = (e as Error).message;
    }
    if (t >= WAIT.length) throw new DandiError(`the DANDI archive did not answer (${why}); try again`);
    await new Promise((r) => setTimeout(r, WAIT[t]));
  }
};

/** What a person may paste: a dandiset (with a folder or a file in it), or one asset. */
export type DandiTarget = { dandiset: string; version?: string; path?: string } | { asset: string; dandiset?: string; version?: string };
/**
 * `000108`, `DANDI:000108/0.2.3`, pages and API addresses of the archive (dandiset, file browser with `location`, asset), or an asset id.
 * Null when it is none of these.
 */
export function parseTarget(text: string): DandiTarget | null {
  const t = text.trim();
  let m = t.match(/^(?:dandi:|dandiset\s*)?(\d{6})(?:\/(draft|\d+\.\d+\.\d+))?$/i);
  if (m) return { dandiset: m[1]!, ...(m[2] ? { version: m[2].toLowerCase() } : {}) };
  if (IS_UUID.test(t)) return { asset: t };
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
    const p = decodeURIComponent(u.pathname + (u.hash.startsWith('#/') ? u.hash.slice(1) : ''));
    m = p.match(new RegExp(`/assets/(${UUID})`));
    const a = m?.[1];
    m = p.match(/\/dandisets?\/(\d{6})(?:\/(?:versions\/)?(draft|\d+\.\d+\.\d+))?/);
    const at = u.searchParams.get('location') ?? new URLSearchParams(u.hash.split('?')[1] ?? '').get('location') ?? undefined;
    if (a) return { asset: a, ...(m ? { dandiset: m[1]!, ...(m[2] ? { version: m[2] } : {}) } : {}) };
    if (m) return { dandiset: m[1]!, ...(m[2] ? { version: m[2] } : {}), ...(at ? { path: at.replace(/^\/+/, '') } : {}) };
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

const IMAGE = /\.(tiff?|btf|png|jpe?g)$/i;
/** the archive's search takes one pattern at a time (capital letters or not) */
const GLOBS = ['*.tif', '*.tiff', '*.btf', '*.jpg', '*.jpeg', '*.png'];
export const LIST_LIMIT = 20000;
const PAGE = 500;

interface Row {
  asset: string;
  blob: string;
  path: string;
  size: number;
  date: string;
}
function row(x: unknown): Row | null {
  const a = obj(x);
  const [asset, blob, path] = [str(a.asset_id, 40), str(a.blob, 40), str(a.path, 1000)];
  if (!IS_UUID.test(asset) || !IS_UUID.test(blob) || !path || !Number.isSafeInteger(a.size) || (a.size as number) <= 0) return null;
  return { asset, blob, path, size: a.size as number, date: str(a.modified ?? a.created, 40).slice(0, 10) };
}
export const blobUrl = (blob: string): string => `${BLOBS}/${blob.slice(0, 3)}/${blob.slice(3, 6)}/${blob}`;
const item = (r: Row): DandiItem => ({
  id: r.asset,
  kind: 'file',
  name: r.path.slice(r.path.lastIndexOf('/') + 1),
  path: r.path,
  props: { ...bidsProperties(r.path), size: r.size, ...(r.date ? { date: r.date } : {}) },
  url: blobUrl(r.blob),
  size: r.size,
});
export interface DandiItem extends CollectionItem {
  url: string;
  size: number;
}

const inParts = async <T, R>(list: readonly T[], n: number, f: (t: T, i: number) => Promise<R>): Promise<R[]> => {
  const out = new Array<R>(list.length);
  let k = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, list.length) }, async () => {
      while (k < list.length) {
        const i = k++;
        out[i] = await f(list[i]!, i);
      }
    }),
  );
  return out;
};

/** one asset by its id, with its content's digest as the archive states it */
export async function assetOf(id: string, get: Get = getJson, signal?: AbortSignal): Promise<{ item: DandiItem; digest: string }> {
  if (!IS_UUID.test(id)) throw new DandiError('not an asset id');
  const a = obj(await get(`${API}/assets/${id}/info/`, signal));
  if (a.zarr) throw new DandiError(`${str(a.path)} is an OME-Zarr; this page opens those soon`);
  const r = row(a);
  if (!r) throw new DandiError('the archive describes this asset in a way this page does not understand');
  const etag = str(obj(obj(a.metadata).digest)['dandi:dandi-etag'], 80);
  if (!/^[0-9a-f]{32}-\d{1,6}$/.test(etag)) throw new DandiError(`${r.path}: the archive gives no checksum for it yet`);
  return { item: item(r), digest: `dandi-etag:${etag}` };
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
export const folderOf = (path: string): string => path.slice(0, path.lastIndexOf('/') + 1);
const ADDRESS = new RegExp(`^${BLOBS}/[0-9a-f]{3}/[0-9a-f]{3}/${UUID}$`);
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

type Side = ReturnType<typeof sideFile> & { pixelFile?: string };

export class DandiCollection implements Collection {
  readonly id: string;
  readonly title: string;
  readonly from: { kind: 'dandi'; dandiset: string; version: string };
  readonly properties = IMAGE_PROPERTIES;
  private readonly folders = new Map<string, Promise<Listed[]>>();
  private readonly json = new Map<string, Promise<unknown>>();
  constructor(
    readonly info: DandisetInfo,
    /** only what is under this folder, or this file */
    readonly under = '',
    private readonly get: Get = getJson,
    private readonly makeThumbnail: (item: DandiItem, px: number, signal?: AbortSignal) => Promise<Blob | null> = async () => null,
  ) {
    this.id = `dandi:${info.id}/${info.version}`;
    this.title = info.title;
    this.from = { kind: 'dandi', dandiset: info.id, version: info.version };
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
  thumbnail(i: CollectionItem, px: number, signal?: AbortSignal): Promise<Blob | null> {
    return this.makeThumbnail(i as DandiItem, px, signal);
  }
  private kept<T>(map: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
    let p = map.get(key);
    if (!p) {
      map.set(key, (p = make()));
      p.catch(() => map.delete(key));
    }
    return p;
  }
  /** what the side files say about an image: its own, and those it inherits from (BIDS), the closest one first */
  private async sideOf(path: string, signal?: AbortSignal): Promise<Side> {
    const { id, version } = this.info;
    const found: string[] = [];
    const urls = new Map<string, string>();
    for (let at = folderOf(path); ; at = folderOf(at.slice(0, -1))) {
      const files = await this.kept(this.folders, at, () => folderFiles(id, version, at, this.get, signal));
      for (const f of files) if (f.size < 1e6) urls.set(f.path, f.url);
      found.push(
        ...inheritedFrom(
          path,
          files.filter((f) => f.size < 1e6).map((f) => f.path),
        ),
      );
      if (!at || files.some((f) => f.path === `${at}dataset_description.json`)) break; // the top of this BIDS dataset
    }
    const said = await inParts(found, 4, async (f) => obj(await this.kept(this.json, f, () => this.get(urls.get(f)!, signal))));
    const k = said.findIndex((j) => j.PixelSize !== undefined);
    return { ...sideFile(Object.assign({}, ...[...said].reverse())), ...(k >= 0 ? { pixelFile: found[k]! } : {}) };
  }
  async resolve(items: readonly CollectionItem[], signal?: AbortSignal): Promise<ResolvedItems> {
    const got = await inParts(items, 6, (i) => assetOf(i.id, this.get, signal));
    // without them the panel asks, and says that they could not be read
    const side = await inParts(got, 6, (g) => this.sideOf(g.item.path, signal).catch(() => null));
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
      return { name: g.name, ...(section ? { section, from: 'stated' as const } : {}), ...(contrast ? { contrast } : {}) };
    });
    const same = (a: number) => {
      const v = side.map((s) => s?.voxel[a] ?? null);
      return v.length && v.every((x) => x !== null && Math.abs(x - v[0]!) <= 1e-6 * v[0]!) ? v[0]! : null;
    };
    const voxel: ResolvedItems['voxel'] = [items.length > 1 ? null : same(0), same(1), same(2)];
    const t = side.map((s) => s?.thickness);
    const thick = t.length && t.every((x) => x !== undefined && x === t[0]) ? t[0] : undefined;
    const from = [...new Set(side.map((s) => s?.pixelFile ?? ''))];
    return {
      files,
      planes,
      voxel,
      ...(voxel[1] !== null ? { voxelFrom: from.length > 1 ? 'the side files of the images' : `the side file ${baseName(from[0]!)}` } : {}),
      ...(side.includes(null) ? { sideFailed: true } : {}),
      ...(thick !== undefined ? { thickness: thick } : {}),
    };
  }
}

/** The collection a target names, and the one image when it names one (without a collection for a bare asset id: then no side file is known). */
export async function openTarget(
  t: DandiTarget,
  get: Get = getJson,
  thumb?: ConstructorParameters<typeof DandiCollection>[3],
): Promise<{ collection: DandiCollection | null; item?: DandiItem }> {
  if ('asset' in t) {
    const { item: one } = await assetOf(t.asset, get);
    return {
      collection: t.dandiset ? new DandiCollection(await dandisetInfo(t.dandiset, t.version, get), '', get, thumb) : null,
      item: one,
    };
  }
  const collection = new DandiCollection(await dandisetInfo(t.dandiset, t.version, get), t.path ?? '', get, thumb);
  if (!t.path || !IMAGE.test(t.path)) return { collection };
  for await (const p of collection.items()) if (p.items[0]) return { collection, item: p.items[0] };
  throw new DandiError(`dandiset ${t.dandiset} has no file ${t.path}`);
}
