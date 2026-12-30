// Virtual volumes: Neuroglancer `precomputed` volumes that are computed in the page and served by the service worker
// (sw.js) under `virtual/<page token>/<kind>/<id>/...`. This module holds the pure parts: URLs, page tokens and ids, the
// `info` JSON, chunk paths, label assembly, replies and their validation, and the cache policy. No DOM, no network.
import { NESTED_SITE, servedPath } from './nested-site.js';

/** Kinds of virtual volume: the stitched slab image, segmentations computed from run parameters, and images opened from files (#269). */
export type VolumeKind = 'slab' | 'seg' | 'vol';
export const VOLUME_KINDS: readonly VolumeKind[] = ['slab', 'seg', 'vol'];
/** the kinds, for the patterns below */
export const KINDS = VOLUME_KINDS.join('|');

/**
 * A request for part of a virtual volume: `path` is `info` or a chunk path `<scale>/<x0>-<x1>_<y0>-<y1>_<z0>-<z1>`; `token`
 * the page token of the URL (null: a URL without one, which the service worker refuses).
 */
export interface VolumeRequest {
  which: VolumeKind;
  id: string;
  path: string;
  token?: string | null;
}

/** The answer to a request. `status` other than 2xx means an error; `body` then holds the message as UTF-8 text. */
export interface VolumeReply {
  status: number;
  type: string;
  body: ArrayBuffer;
}

/**
 * The path of `url` relative to a service worker's `scope`, or null when the URL is on another origin, outside the scope, or
 * inside a site nested under it. The production worker's scope (`/allineate/`) also covers the sandbox under
 * `/allineate/staging/` and the previews under `/allineate/pr-<n>/`: each has its own worker and pages, which the production
 * worker must leave alone (and the reverse holds by the scope check).
 */
export function scopedPath(url: string, scope: string): string | null {
  let u: URL, s: URL;
  try {
    u = new URL(url);
    s = new URL(scope);
  } catch {
    return null;
  }
  if (u.origin !== s.origin || !u.pathname.startsWith(s.pathname)) return null;
  const rel = u.pathname.slice(s.pathname.length);
  const served = servedPath(url).slice(servedPath(scope).length);
  return NESTED_SITE.test(rel) || NESTED_SITE.test(served) ? null : rel;
}

// ---- page tokens (issue #73): every Neuroglancer page load picks a random token; the URLs of the volumes it serves carry
// it, and the service worker sends a request only to the page whose token the URL names (never to another tab).

/** A page token: 32 lowercase hex digits (128 random bits). */
export const PAGE_TOKEN = /^[0-9a-f]{32}$/;

/** A new page token. `random` fills the array (default: crypto.getRandomValues). */
export function newPageToken(random: (a: Uint8Array<ArrayBuffer>) => Uint8Array = (a) => crypto.getRandomValues(a)): string {
  return [...random(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const VIRTUAL_PATH = new RegExp(`/virtual/(?:([0-9a-f]{32})/)?(${KINDS})/([^/]+)/(.*)$`);
const toRequest = (m: RegExpMatchArray): VolumeRequest | null => {
  try {
    return { which: m[2] as VolumeKind, id: decodeURIComponent(m[3] ?? ''), path: decodeURIComponent(m[4] ?? ''), token: m[1] ?? null };
  } catch {
    return null; // malformed percent-encoding
  }
};
/** Parse a request URL path (`.../virtual/[<token>/]<kind>/<id>/<path>`), or null when it is not a virtual-volume URL. */
export function parseVirtualPath(pathname: string): VolumeRequest | null {
  const m = pathname.match(VIRTUAL_PATH);
  return m ? toRequest(m) : null;
}

/**
 * The virtual-volume request of a URL the service worker intercepted, or null when it must not answer it: only URLs of
 * its own origin, directly under its scope (`<scope>virtual/<token>/<kind>/<id>/<path>`). Requests to other sites, paths
 * that merely contain `/virtual/`, and a pull request preview's volumes (`<scope>pr-<n>/virtual/...`, which its own worker
 * answers; scopedPath) go to the network as usual.
 */
export function virtualRequestOf(url: string, scope: string): VolumeRequest | null {
  let s: URL;
  try {
    s = new URL(scope);
  } catch {
    return null;
  }
  const rel = s.pathname.endsWith('/') ? scopedPath(url, scope) : null;
  const m = rel === null ? null : ('/' + rel).match(new RegExp('^' + VIRTUAL_PATH.source));
  return m ? toRequest(m) : null;
}

const VIRTUAL_SOURCE = new RegExp(`((?:precomputed|zarr)://)https?://[^"'\\s]*?/virtual/(?:[0-9a-f]{32}/)?(${KINDS})/`, 'g');
/**
 * Point the virtual volume URLs in a text (a Neuroglancer state as JSON, or in its URL-safe form with single quotes) at this
 * site and this page's token, whatever host and token they name (a link made in another tab, on another host, or before
 * tokens existed).
 */
export function withPageToken(text: string, site: string, token: string): string {
  return text.replace(
    sourceStarts(text),
    (_m, scheme: string, kind: string) => `${scheme}${new URL(`virtual/${token}/${kind}/`, site).href}`,
  );
}
/**
 * VIRTUAL_SOURCE where a string of `text` begins, and nowhere inside one. Tried at every "precomputed://" of a long text, each time to
 * its end, it took half a minute for a link of 300 KB (issue #356); and an address inside another site's address is that site's. A
 * string begins after a quote with no backslash before it: a double one in JSON, a single one in the URL-safe form.
 */
const sourceStarts = (text: string): RegExp => new RegExp(`(?<=^|(?<!\\\\)${/["']/.exec(text)?.[0] ?? '"'})${VIRTUAL_SOURCE.source}`, 'g');

const OUR_VOLUMES = /(?<=^|(?<!\\)")((?:precomputed|zarr):\/\/)https?:\/\/[^"]*?\/virtual\//g;
/** The state of a link that may come from another host, with the virtual volumes in it at `site` (their token and id as they are). */
export function onThisSite<T>(state: T, site: string): T {
  return JSON.parse(JSON.stringify(state).replace(OUR_VOLUMES, (_m, scheme: string) => scheme + new URL('virtual/', site).href)) as T;
}

/**
 * Layers a person allowed, with this page's token in the sources that are this site's own volumes (`<site>virtual/...`, as
 * classifySource writes them) and nowhere else: a source on another site loads from the address the person saw, whatever is in it,
 * and never carries the token.
 */
export function layersWithPageToken<L>(layers: readonly L[], site: string, token: string): L[] {
  const own = new URL('virtual/', site).href;
  const point = (url: unknown) =>
    typeof url === 'string' && /^(?:precomputed|zarr):\/\//.test(url) && url.slice(url.indexOf('://') + 3).startsWith(own)
      ? withPageToken(url, site, token)
      : url;
  const source = (s: unknown) => (s && typeof s === 'object' && 'url' in s ? { ...s, url: point(s.url) } : point(s));
  return layers.map((l) => {
    const from = (l as { source?: unknown }).source;
    return from === undefined ? l : { ...l, source: Array.isArray(from) ? from.map(source) : source(from) };
  });
}

/** `withPageToken` for a Neuroglancer URL hash (`#!` + the state as JSON, raw or percent-encoded); other hashes unchanged. */
export function hashWithPageToken(hash: string, site: string, token: string): string {
  if (!hash.startsWith('#!')) return hash;
  const raw = hash.slice(2);
  let text: string;
  try {
    text = decodeURIComponent(raw);
  } catch {
    return hash;
  }
  const out = withPageToken(text, site, token);
  if (out === text) return hash;
  return '#!' + (text === raw ? out : encodeURIComponent(out));
}

/** The key the service worker routes by: one volume, whatever the chunk (a segmentation id without its `.stamp`). */
export function volumeKey(which: VolumeKind, id: string): string {
  return which + ':' + (which === 'seg' ? splitSegId(id).id : id);
}

/**
 * The URL of a virtual volume (`<base>virtual/[<token>/]<kind>/<id>`): `base` is the site root (the directory that serves
 * sw.js), `token` the page token of the page that serves it (null: no token, which only a page rewrites before use).
 */
export function volumeUrl(which: VolumeKind, id: string, base: string, token: string | null = null): string {
  return new URL(`virtual/${token ? token + '/' : ''}${which}/${id}`, base).href;
}

/**
 * A virtual volume as a Neuroglancer source URL. This is the one builder of volume URLs: a layer added at runtime (a
 * channel, a result, a test volume) gets its URL from here with its page's token (the hook's `volumes.sourceUrl`), so the
 * service worker routes it to that page; `volumeIdOf` parses both forms back.
 */
export function volumeSourceUrl(which: VolumeKind, id: string, base: string, token: string | null = null): string {
  return which === 'vol' ? zarrSourceUrl(which, id, base, token) : 'precomputed://' + volumeUrl(which, id, base, token);
}
/** The same volume in its OME-Zarr form (zarrface.ts), for images that have an axis without a unit, and labels on them. */
export const zarrSourceUrl = (which: VolumeKind, id: string, base: string, token: string | null = null): string =>
  'zarr://' + volumeUrl(which, id, base, token) + '/';

/**
 * What a stitched slab's voxels hold: the stored counts (false), even illumination (issue #236) with the strips at corrected places
 * and the sharper one where two overlap ('joined', issue #295, join.ts), or the counts of the former seam correction (true), which
 * the page no longer offers.
 */
export type SlabValues = boolean | 'joined' | 'places';

/**
 * The volume id of a stitched slab: its strips' zarr ids in slab order joined by `+`, then `~j` (even illumination, at corrected places),
 * `~p` (stored counts at corrected places) or `~s` (seams).
 */
export function slabVolumeId(ids: readonly string[], values: SlabValues = false): string {
  return ids.join('+') + (values === 'joined' ? '~j' : values === 'places' ? '~p' : values ? '~s' : '');
}

/** The strips and values of a stitched slab's volume id; `joined` only where it holds (~j and ~p) */
export interface SlabId {
  ids: string[];
  seams: boolean;
  even: boolean;
  joined?: true;
}

/** The strips and values of a stitched slab's volume id (`slabVolumeId` back), or null when it is not one. */
export function parseSlabId(id: string): SlabId | null {
  const m = id.match(/^([0-9a-f-]+(?:\+[0-9a-f-]+)*)(~[sjp])?$/);
  if (!m) return null;
  const joined = m[2] === '~j' || m[2] === '~p';
  return { ids: (m[1] ?? '').split('+'), seams: m[2] === '~s', even: m[2] === '~j', ...(joined ? { joined } : {}) };
}

/** The URL of a stitched slab with other values; URLs that are not a stitched slab stay as they are. */
export function withSlabValues(url: string, values: SlabValues): string {
  const v = volumeIdOf(url);
  const s = v && v.which === 'slab' ? parseSlabId(v.id) : null;
  return v && s ? url.replace(v.id, slabVolumeId(s.ids, values)) : url;
}

/** A segmentation volume id is `<base64url run parameters>[.<stamp>]`; a new stamp makes Neuroglancer fetch it again. */
export function splitSegId(idFull: string): { id: string; stamp: string | null } {
  const i = idFull.indexOf('.');
  return i < 0 ? { id: idFull, stamp: null } : { id: idFull.slice(0, i), stamp: idFull.slice(i + 1) };
}

const VOLUME_URL = new RegExp(`virtual/(?:([0-9a-f]{32})/)?(${KINDS})/([^/?#]+)`);
/**
 * The volume id (and page token) of a virtual source URL, in either form: `.../virtual/<token>/<kind>/<id>` (issue #73) or
 * `.../virtual/<kind>/<id>` (links made before page tokens; token null). Null when it is not a virtual volume URL.
 */
export function volumeIdOf(url: string): { which: VolumeKind; id: string; token: string | null } | null {
  const m = url.match(VOLUME_URL);
  return m ? { which: m[2] as VolumeKind, id: m[3] ?? '', token: m[1] ?? null } : null;
}

/** Whether any of these source URLs reads the given virtual volume (whatever its stamp, or with this exact stamp). */
export function sourceUrlsHave(urls: readonly string[], which: VolumeKind, id: string, exact = false): boolean {
  const key = volumeKey(which, id);
  return urls.some((u) => {
    const v = volumeIdOf(u);
    return !!v && (exact ? v.which === which && v.id === id : volumeKey(v.which, v.id) === key);
  });
}

// ---- run parameters <-> volume id (base64url of the JSON, UTF-8, no padding): links made by the pilot keep working

function bytesToBinary(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return s;
}

/** Encode run parameters as a volume id. */
export function encodeParams(o: unknown): string {
  const b64 = btoa(bytesToBinary(new TextEncoder().encode(JSON.stringify(o))));
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decode a volume id (without its stamp) back to run parameters. Throws on anything that is not such an id. */
export function decodeParams<T = unknown>(id: string): T {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('not a volume id');
  const bin = atob(id.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as T;
}

// ---- precomputed info

export type DataType = 'uint8' | 'int8' | 'uint16' | 'int16' | 'uint32' | 'int32' | 'uint64' | 'float32';
const BYTES: Record<DataType, number> = { uint8: 1, int8: 1, uint16: 2, int16: 2, uint32: 4, int32: 4, uint64: 8, float32: 4 };
export const bytesPerVoxel = (t: DataType): number => BYTES[t];

export interface ScaleInfo {
  key: string;
  size: [number, number, number];
  resolution: [number, number, number];
  chunk_sizes: [number, number, number][];
  encoding: 'raw';
  voxel_offset: [number, number, number];
}
export interface PrecomputedInfo {
  '@type': 'neuroglancer_multiscale_volume';
  type: 'image' | 'segmentation';
  data_type: DataType;
  num_channels: number;
  scales: ScaleInfo[];
  /** ours, not Neuroglancer's: axes (x, y, z) whose voxel size is not known; `resolution` then counts 1000 per pixel (zarrface.ts) */
  pixelAxes?: [boolean, boolean, boolean];
}

/** A pyramid level as the zarr readers describe it: voxel spacing (um) and shape (voxels), both z, y, x. */
export interface LevelGeometry {
  sp: readonly number[];
  shape: readonly number[];
  /** a slab: the first voxel of the grid, counted from the slab's zero point (0 or less; zarr.js, widen), and from where to where it is shown */
  start?: readonly number[];
  frame?: { from: readonly number[]; to: readonly number[] };
}

/** `info` of the virtual stitched slab: one scale per pyramid level, uint16 counts, x y z order, counted from the slab's zero point. */
export function slabInfo(levels: readonly LevelGeometry[]): PrecomputedInfo {
  const scales = levels.map((L, l): ScaleInfo => {
    const from = L.frame?.from ?? [0, 0, 0];
    const to = L.frame?.to ?? L.shape;
    const size = (a: number) => (to[a] ?? 0) - (from[a] ?? 0);
    return {
      key: String(l),
      size: [size(2), size(1), size(0)],
      resolution: [(L.sp[2] ?? 0) * 1000, (L.sp[1] ?? 0) * 1000, (L.sp[0] ?? 0) * 1000],
      chunk_sizes: [[128, 128, 32]],
      encoding: 'raw',
      voxel_offset: [from[2] ?? 0, from[1] ?? 0, from[0] ?? 0],
    };
  });
  return { '@type': 'neuroglancer_multiscale_volume', type: 'image', data_type: 'uint16', num_channels: 1, scales };
}

/** Geometry of a segmentation volume (x, y, z): size in voxels, resolution in nm, voxel offset of its origin. */
export interface SegGeometry {
  size: [number, number, number];
  res: [number, number, number];
  vo: [number, number, number];
  /** as in PrecomputedInfo, for labels on an image that has an axis without a known size */
  pixelAxes?: [boolean, boolean, boolean];
}

/** `info` of a segmentation volume: one scale, uint32 labels. */
export function segInfo(g: SegGeometry): PrecomputedInfo {
  return {
    '@type': 'neuroglancer_multiscale_volume',
    type: 'segmentation',
    data_type: 'uint32',
    num_channels: 1,
    ...(g.pixelAxes ? { pixelAxes: g.pixelAxes } : {}),
    scales: [{ key: '0', size: g.size, resolution: g.res, chunk_sizes: [[64, 64, 16]], encoding: 'raw', voxel_offset: g.vo }],
  };
}

// ---- chunks

/** A box in voxels, half-open: [x0, x1, y0, y1, z0, z1] (precomputed chunk names use this order). */
export type Box3 = [number, number, number, number, number, number];

/** Parse `<scale>/<x0>-<x1>_<y0>-<y1>_<z0>-<z1>` (coordinates may be negative). */
export function parseChunkPath(path: string): { scale: string; box: Box3 } | null {
  const m = path.match(/^([^/]+)\/(-?\d+)-(-?\d+)_(-?\d+)-(-?\d+)_(-?\d+)-(-?\d+)$/);
  if (!m) return null;
  const box = m.slice(2).map(Number) as Box3;
  if (box[1] <= box[0] || box[3] <= box[2] || box[5] <= box[4]) return null;
  return { scale: m[1] ?? '', box };
}

/** A chunk box clipped to a scale's extent (voxel_offset .. voxel_offset + size); null when nothing is left. */
export function clipToScale(box: Box3, s: ScaleInfo): Box3 | null {
  const out = box.slice() as Box3;
  for (let a = 0; a < 3; a++) {
    const lo = s.voxel_offset[a] ?? 0;
    const hi = lo + (s.size[a] ?? 0);
    out[2 * a] = Math.max(lo, box[2 * a] ?? 0);
    out[2 * a + 1] = Math.min(hi, box[2 * a + 1] ?? 0);
    if (out[2 * a + 1]! <= out[2 * a]!) return null;
  }
  return out;
}

export const boxVoxels = (b: Box3): number => (b[1] - b[0]) * (b[3] - b[2]) * (b[5] - b[4]);

/** Byte length a raw chunk of `box` must have. */
export function expectedBytes(box: Box3, info: PrecomputedInfo): number {
  return boxVoxels(box) * bytesPerVoxel(info.data_type) * info.num_channels;
}

/** A block of labels in level-local voxel indices (half-open), x fastest: lab[((z - z0) * h + (y - y0)) * w + (x - x0)]. */
export interface LabelBlock {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
  lab: Uint32Array;
}

/** Fill a chunk (global voxel box, x fastest) from label blocks placed at voxel offset `vo`; voxels no block covers are 0. */
export function assembleLabels(blocks: readonly LabelBlock[], box: Box3, vo: readonly number[]): Uint32Array {
  const [x0, x1, y0, y1, z0, z1] = box;
  const W = x1 - x0;
  const H = y1 - y0;
  const out = new Uint32Array(W * H * (z1 - z0));
  const [ox = 0, oy = 0, oz = 0] = vo;
  for (const b of blocks) {
    const gx0 = Math.max(x0, b.x0 + ox);
    const gx1 = Math.min(x1, b.x1 + ox);
    const gy0 = Math.max(y0, b.y0 + oy);
    const gy1 = Math.min(y1, b.y1 + oy);
    const gz0 = Math.max(z0, b.z0 + oz);
    const gz1 = Math.min(z1, b.z1 + oz);
    if (gx0 >= gx1 || gy0 >= gy1 || gz0 >= gz1) continue;
    const bw = b.x1 - b.x0;
    const bh = b.y1 - b.y0;
    for (let z = gz0; z < gz1; z++)
      for (let y = gy0; y < gy1; y++) {
        const o = ((z - z0) * H + (y - y0)) * W + (gx0 - x0);
        const q = ((z - oz - b.z0) * bh + (y - oy - b.y0)) * bw + (gx0 - ox - b.x0);
        out.set(b.lab.subarray(q, q + (gx1 - gx0)), o);
      }
  }
  return out;
}

/** log(I + 1) values back to uint16 counts (rounded, clamped). */
export function countsFromLog(v: ArrayLike<number>): Uint16Array {
  const out = new Uint16Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = Math.max(0, Math.min(65535, Math.round(Math.exp(v[i] ?? 0) - 1)));
  return out;
}

// ---- replies

const enc = (s: string): ArrayBuffer => {
  const u = new TextEncoder().encode(s);
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
};

/** A JSON reply. */
export const jsonReply = (o: unknown): VolumeReply => ({ status: 200, type: 'application/json', body: enc(JSON.stringify(o)) });

/** A raw chunk reply (the bytes of `data`, copied when `data` is a view into a larger buffer). */
export function chunkReply(data: ArrayBufferView): VolumeReply {
  const { buffer, byteOffset, byteLength } = data;
  const body =
    byteOffset === 0 && byteLength === buffer.byteLength
      ? (buffer as ArrayBuffer)
      : (buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer);
  return { status: 200, type: 'application/octet-stream', body };
}

/** An error reply: never 2xx, the message as text (Neuroglancer treats it as a failed request, never as data). */
export function errorReply(status: number, message: string): VolumeReply {
  const s = status >= 200 && status < 300 ? 500 : status;
  return { status: s, type: 'text/plain; charset=utf-8', body: enc(message) };
}

export const replyText = (r: VolumeReply): string => new TextDecoder().decode(r.body);

/** Whether a path asks for a volume's description (JSON), not for voxels. */
export const isMetaPath = (path: string): boolean => path === 'info' || path === '.zattrs' || /^\d+\/\.zarray$/.test(path);

/**
 * Check a reply before it reaches Neuroglancer: it must be an object with a numeric status and an ArrayBuffer body; a 2xx
 * chunk must be binary and, when the expected size is known, exactly that many bytes. Anything else becomes an error reply,
 * so text can never be decoded as image data or labels.
 */
export function checkReply(r: unknown, req: VolumeRequest, expected: number | null = null): VolumeReply {
  if (!r || typeof r !== 'object') return errorReply(502, `virtual volume ${req.which}/${req.path}: the page sent no reply`);
  const { status, type, body } = r as Partial<VolumeReply>;
  if (!(body instanceof ArrayBuffer)) return errorReply(502, `virtual volume ${req.which}/${req.path}: reply without a body`);
  const st = typeof status === 'number' && status >= 100 && status < 600 ? status : 200;
  const ty = typeof type === 'string' ? type : 'application/octet-stream';
  if (st < 200 || st >= 300) return { status: st, type: /^text\//.test(ty) ? ty : 'text/plain; charset=utf-8', body };
  if (isMetaPath(req.path)) {
    if (!/json/.test(ty)) return errorReply(502, `virtual volume ${req.which}: ${req.path} is not JSON (${ty})`);
    return { status: st, type: ty, body };
  }
  if (/^text\/|json/.test(ty)) return errorReply(502, `virtual volume ${req.which}/${req.path}: chunk reply is ${ty}, not binary`);
  if (expected !== null && body.byteLength !== expected)
    return errorReply(502, `virtual volume ${req.which}/${req.path}: chunk has ${body.byteLength} bytes, expected ${expected}`);
  return { status: st, type: ty, body };
}

// ---- cache policy

/**
 * Cache policy of virtual volumes:
 * - responses carry `cache-control: no-store`: the browser HTTP cache never keeps them, so a regenerated volume (same
 *   parameters, new stamp) or a fixed error is always fetched again; Neuroglancer keeps its own in-memory chunk cache;
 * - error replies are never cached anywhere;
 * - the page keeps the segmentations of every layer in its view, plus the last MAX_SEG_RESULTS others (least recently used
 *   dropped first); a dropped one is regenerated from the parameters in its id when it is requested again (a displayed one
 *   is never dropped: with more layers than that, every pan would recompute them, and re-run Python);
 * - the page keeps the last MAX_SLABS opened stitched slabs (each holds its own bounded chunk cache in zarr.js).
 */
export const CACHE_POLICY = { headers: { 'cache-control': 'no-store' }, MAX_SEG_RESULTS: 5, MAX_SLABS: 4 } as const;
/** Headers of every response the service worker makes up: no caching, and no content sniffing (issue #73). */
export const RESPONSE_HEADERS = { ...CACHE_POLICY.headers, 'x-content-type-options': 'nosniff' } as const;

/** A small least-recently-used map. */
export class Lru<K, V> {
  private readonly m = new Map<K, V>();
  /** `pinned`, asked when an entry has to go: keys that are never dropped while it lists them (the map may then exceed `max`) */
  constructor(
    readonly max: number,
    private readonly pinned?: () => ReadonlySet<K>,
  ) {}
  get(k: K): V | undefined {
    const v = this.m.get(k);
    if (v !== undefined) {
      this.m.delete(k);
      this.m.set(k, v);
    }
    return v;
  }
  has(k: K): boolean {
    return this.m.has(k);
  }
  set(k: K, v: V): this {
    this.m.delete(k);
    this.m.set(k, v);
    if (this.m.size > this.max) {
      const pin = this.pinned?.();
      for (const old of [...this.m.keys()]) {
        if (this.m.size <= this.max) break;
        if (old !== k && !pin?.has(old)) this.m.delete(old); // least recently used first; never the entry just set
      }
    }
    return this;
  }
  delete(k: K): boolean {
    return this.m.delete(k);
  }
  keys(): K[] {
    return [...this.m.keys()];
  }
  get size(): number {
    return this.m.size;
  }
}
