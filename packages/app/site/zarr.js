import { UNPACK } from './unpack.js';
/** who hears how a read goes on, by the signal that the read was given: (files that came, files that are asked for) => void, each time one more */
export const PARTS = new WeakMap();

export const S3 = 'https://dandiarchive.s3.amazonaws.com/zarr/';
export const clamp = (v, a, b) => Math.min(Math.max(v, a), b);

// The archive answers over HTTP/1.1, so a browser has six connections to it, whatever is asked at once. All strips wait in this one
// line: the coarsest level goes first (it covers the most of the view with the fewest bytes), then who came first. A read that nobody
// waits for any more leaves the line at once.
export class Line { constructor(n, wait = () => false) { this.n = n; this.wait = wait; this.q = []; this.run = 0; }   // wait(level): no read of this level now
  async go(level, fn, signal) {
    await new Promise((start, reject) => {
      if (signal && signal.aborted) return reject(abortError(signal));
      const me = { level, start: () => { signal && signal.removeEventListener('abort', leave); start(); } };
      const leave = () => { this.q.splice(this.q.indexOf(me), 1); reject(abortError(signal)); };
      if (signal) signal.addEventListener('abort', leave, { once: true });
      const at = this.q.findIndex((o) => o.level < level); this.q.splice(at < 0 ? this.q.length : at, 0, me); this.next();
    });
    try { return await fn(); } finally { this.run--; this.next(); }
  }
  next() { while (this.run < this.n && this.q.length && !this.wait(this.q[0].level)) { this.run++; this.q.shift().start(); } }
}
export const LINE = new Line(8, (level) => UNPACK.full(level));                    // no more is read while many chunks wait to be unpacked
UNPACK.onroom = () => LINE.next();
// The reads from the archive that run now (issue #442). A connection that stalls gives no error by itself, and a slow one has not stalled: a read ends
// when nothing came for Zarr.quietLimit. It may first wait for one of the six connections: what comes for others counts for it too, but only until a
// read asked for after it is answered, since then it has a connection. A small picture goes behind all others, so it has no limit until it is answered.
// Counted in four ticks, not by the clock: after the page itself stood still, what came meanwhile is read before the next tick.
// What takes the connections is not always heard: another tab, and in a hidden tab the MRI. A read that waits behind these can count as silent. That
// costs little: nothing of it has come yet, and it is asked for again.
// Small files and lists of files (`small`) count too. The page asks for some of them outside the viewer's frame, with a copy of this file of its own: `n`, the
// time of asking, is the same clock in both, so shell.js can tell its reads what came in the frame (`follow`, issue #438).
// The browser's cache answers without a connection, and does not say so: the archive sends no Timing-Allow-Origin. So an answer within Zarr.cacheTime does
// not show that reads asked for before it have a connection.
export const READS = {
  on: new Set(), n: 0, answered: 0, timer: 0,
  heard: -Infinity,                                                            // when something last came (Date.now())
  outside: 0,                                                                  // how many parts are on their way that the page hears of only when they are whole: Neuroglancer reads the MRI itself (ng-hook.js)
  seen: 0, looked: 0, awake: 0,                                                // `follow`: the other copy's `heard` at the last look, the time of that look, and the first look after a pause
  all: false,                                                                  // whether this page hears what comes for others (ng-hook.js). If not, a read has no limit until it is answered: it may stand behind them
  /** `read(signal, came)` is one read; it calls `came` when its answer begins, and for each piece of it. `last`: when something last came that counts for it.
   *  A read that takes the place of one that was given up brings no news, so its start does not count */
  async go(signal, read, { behind = false, small = false } = {}) {
    this.n = Math.max(this.n + 1e-3, Date.now());                              // no two alike
    const ctl = new AbortController(), stop = () => ctl.abort(), me = { n: this.n, ticks: 0, waits: true, asked: Date.now(), last: this.heard, began: 0, behind, small, stop, why: '' };
    const came = () => { const now = me.last = Date.now(); me.ticks = 0; if (me.waits) { me.waits = false; me.began = now; if (now - me.asked > Zarr.cacheTime) this.answered = Math.max(this.answered, me.n); } this.hear(); };
    if (signal.aborted) stop(); signal.addEventListener('abort', stop); this.on.add(me); this.timer ||= setInterval(() => this.tick(), Zarr.quietLimit / 4);
    try { return await read(ctl.signal, came); } catch (e) { throw me.why ? Object.assign(new Error(me.why), { silent: true }) : e; }
    finally { signal.removeEventListener('abort', stop); this.on.delete(me); if (!this.on.size) { clearInterval(this.timer); this.timer = 0; } }
  },
  /** something came: for one of these reads, or for another one that takes a connection (Neuroglancer reads the MRI itself, ng-hook.js). `answered`: of another
   *  copy of this file, when it asked for the latest of its reads that were answered */
  hear(answered = 0) {
    this.heard = Date.now(); this.answered = Math.max(this.answered, answered);
    for (const r of this.on) if (r.waits && r.n > this.answered) { r.ticks = 0; r.last = this.heard; }
  },
  tick() {
    for (const r of this.on) {
      if (r.small && r.began && Date.now() - r.began > Zarr.smallLimit) r.why = `not complete after ${Zarr.smallLimit / 60000} minutes`;
      else if (!(r.waits && (r.behind || !(this.all || r.small))) && ++r.ticks > 4) r.why = `nothing came from the archive for ${Zarr.quietLimit / 1000} s`;
      if (r.why) r.stop();
    }
  },
  /** each second (shell.js): what came in the viewer's frame since the last look. `other`: the frame's copy of this object */
  follow(other) {
    const now = Date.now(); if (now - this.looked > 10000) this.awake = now; this.looked = now;   // the computer slept, or the page stood still: the archive gets its time anew
    if (!other) return; this.outside = other.outside || 0; if (other.heard > this.seen) { this.seen = other.heard; this.hear(other.answered); }
  },
  /** whether nothing came for too long for a small file or a list that waits since `since`. Longer while parts come that are heard only when they are whole */
  late(since) {
    const last = Math.max(since, this.awake, ...[...this.on].filter((r) => r.small).map((r) => r.last));
    return Date.now() - last >= (this.outside ? Zarr.quietLimit : Zarr.newsLimit);
  },
};
/** the bytes of an answer, read piece by piece; `came` is called for each */
async function bytesOf(r, came) {
  const { body } = r; if (!body) return new Uint8Array(await r.arrayBuffer());
  const from = body.getReader(), pieces = []; let n = 0;
  for (;;) { const { done, value } = await from.read(); if (done) break; came(); pieces.push(value); n += value.length; }
  const all = new Uint8Array(n); n = 0; for (const p of pieces) { all.set(p, n); n += p.length; }
  return all;
}

// Strips the archive lists but does not hold completely, found so far on this page: zarr id -> 'data' (metadata or a level is
// missing) or 'place' (no voxel size and position). A Slab leaves them out; the shell names them, and those with no image data ('image').
export const lacking = new Map();
// Strips whose file states no real voxel size: id -> { said, used }, um (z, y, x). The first strip of six slabs says 1 x 1 x 1 um, and
// all the others agree on another size. Only then is it replaced, in the strip itself, so everything that reads the slab gets it. Other
// differences stay as the files state them (76 LEC: two strips of another height). Rounding differs by 0.03 % between strips.
export const resized = new Map();
// Images that took the place of others in the archive (issue #242), of those read so far: zarr id -> { was: the ids before it, oldest first; filled: as for describe;
// moved: how far (um) its tissue lies from where the page showed it before, when it does (StripJoin.other), known once a slab with it was joined }
export const replaced = new Map();
/**
 * Whether what names the image `kept` (zarr ids joined by "+", as in a label file) was made on the image `now`: null when not, or { filled, moved }. `filled`: the strips of `now` that got room for
 * missing camera images since. Without any the grid is the same, and labels hold. `moved`: strips of a slab, [id, um], that lie elsewhere since: what was made before is still at the earlier place. The strips of `now` must have been read
 */
export function madeOn(kept, now) {
  const a = String(kept).split('+'), b = String(now).split('+'), filled = [], moved = []; if (a.length !== b.length) return null;
  for (const [i, id] of b.entries()) { if (a[i] === id) continue; const r = replaced.get(id); if (!r || !r.was.includes(a[i])) return null; if (r.filled) filled.push(id); if (r.moved && b.length > 1) moved.push([id, r.moved]); }
  return { filled, moved };
}
const SIZE_TOL = 1e-3;
/** the voxel size for the one strip that says 1 um: what most of the others say, when all of them agree; else null. `sizes`: um (z, y, x) of each strip */
export function agreedSize(sizes) {
  const one = sizes.flatMap((s, i) => (s.every((v) => v === 1) ? [i] : [])), others = sizes.filter((_, i) => !one.includes(i));
  if (one.length !== 1 || others.length < 2 || !others.every((s) => s.every((v, a) => Math.abs(v / others[0][a] - 1) < SIZE_TOL))) return null;
  const count = (s) => others.filter((q) => String(q) === String(s)).length;
  return { strip: one[0], used: others.reduce((best, s) => (count(s) > count(best) ? s : best)) };
}
// A JSON file of a zarr. S3 answers 404, or 403, for a file that is not there; anything else that fails is an error of the read.
// `listing`: a listing of its files instead, as text; the ms before it is asked for again at once. That is only for a broken connection or a 403:
// an archive that is busy (429, 5xx) or slow must not get more requests, so the caller asks again later (issue #395).
// Without a limit for silence, a connection that stalls would keep a slab from opening (#268). `signal`: stops the read, when it does not stay behind. `later`: a signal. Until it fires, the read stays behind the others that wait for a connection, without a limit, since that wait would count.
// Then it is asked again like any other, which is no failure: the browser cannot move a read that waits (issue #371).
async function meta(url, later, signal = new AbortController().signal, listing = null) {
  // tried again like a chunk (Zarr._load): a passing 403 or server error must not leave out a strip and move the others
  const d = listing || Zarr.retryDelays;
  for (let t = 0, err; ; t++) {
    const behind = later && !later.aborted;
    const read = async (how, came = () => {}) => {
      const r = await fetch(url, how); came(); if (r.ok) { const text = new TextDecoder().decode(await bytesOf(r, came)); return listing ? text : JSON.parse(text); }
      if (r.status === 404 || (r.status === 403 && t >= Math.min(2, d.length))) throw Object.assign(new Error('the archive does not hold all files of this strip'), { lacks: 'data' });
      throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
    };
    try { return await (behind ? read({ priority: 'low', signal: later }) : READS.go(signal, (stop, came) => read({ signal: stop }, came), { small: true })); } catch (e) {
      if (e.lacks || signal.aborted) throw e; if (behind && later.aborted) { t--; continue; }
      err = e.message; if (listing && (e.silent || e.status > 403)) t = d.length;
    }
    if (t >= d.length) throw new Error(`could not read the strip's ${listing ? 'list of files' : 'metadata'} (${err}); try again`);
    await sleep(d[t], signal);
  }
}

// A strip is stored in one of two forms (issue #242): OME-Zarr 0.4 in Zarr v2, or 0.6 in Zarr v3. While the images of the dandiset are replaced one by one, a slab has both.
const about = (base, later, signal) => meta(`${base}/.zattrs`, later, signal).catch((e) => { if (e.lacks !== 'data') throw e; return meta(`${base}/zarr.json`, later, signal); });
/**
 * What the description of a strip says: { v: 2 or 3, levels: [{ path, sp, tr }], before, was, filled }, um (z, y, x). `tr` is the place of level 0 for every level: old files
 * state one for all, and new ones the middle of each level's first voxel. `levels` is null when it gives no voxel size.
 * `before`: { sp, tr } of level 0 as the image stated them, when it carries a `correction`: `levels` has the corrected ones then. `was`: the ids of the zarrs that stood in
 * its place before, oldest first. `filled`: camera images that were missing are empty parts now, so what was measured along x on the file before does not hold
 */
export function describe(doc) {
  const v = doc.zarr_format === 3 ? 3 : 2, attrs = v === 3 ? doc.attributes || {} : doc, m = (attrs.ome || attrs).multiscales[0], own = attrs.allineate || {};
  const place = (ts) => { const all = (ts || []).flatMap((t) => (t.type === 'sequence' ? t.transformations : [t])), of = (k) => (all.find((t) => t.type === k) || {})[k], sp = of('scale'); return sp && { sp: sp.slice(-3), tr: (of('translation') || [0, 0, 0]).slice(-3) }; };
  const all = m.datasets.map((d) => ({ path: d.path, ...place(d.coordinateTransformations) })), first = all[0];
  const fix = (m.coordinateTransformations || []).find((t) => t.name === 'correction'), by = fix && place([fix]); if (fix && !by) throw new Error('the correction in the file of this strip has a form that this page cannot read');
  const past = own.numbers_before || {}, was = [...(Array.isArray(past.earlier_zarr_ids) ? past.earlier_zarr_ids : []), past.zarr_id].filter((id) => UUID.test(String(id)));
  // The correction is taken off with a rounding error, which can make the grid of a slab a voxel longer. So the numbers before are used as they were written, when they are the same
  const said = fix && place(((past.coordinateTransformations || [])[0] || {}).coordinateTransformations), exact = (k, v) => (said && v.every((n, a) => Math.abs(n - said[k][a]) < 1e-6) ? said[k] : v);
  if (own.corrected === true && !by) throw new Error('the file of this strip says that its place is corrected, but does not say how. So this page cannot tell where it belongs');
  return { v, levels: all.every((L) => L.sp) ? all.map((L) => ({ ...L, tr: first.tr })) : null, was, filled: !!((own.transforms || {}).correction || {}).missing_images,
    before: by && first.sp ? { sp: exact('sp', first.sp.map((q, a) => q / by.sp[a])), tr: exact('tr', first.tr.map((q, a) => (q - by.tr[a]) / by.sp[a])) } : null };
}
/** shape, chunks and files of a level, from its .zarray or zarr.json. `shard`: how many chunks a file holds along each axis (Zarr v3) */
function layout(za, v) {
  if (v === 2) return { shape: za.shape.slice(-3), chunks: za.chunks.slice(-3), files: '0/0/' };
  const c = za.codecs[0], k = c.configuration || {}, names = (l) => (l || []).map((q) => q.name).join(), outer = za.chunk_grid.configuration.chunk_shape, chunks = k.chunk_shape;
  if (za.data_type !== 'uint16' || c.name !== 'sharding_indexed' || names(k.codecs) !== 'bytes,blosc' || names(k.index_codecs) !== 'bytes,crc32c' || k.index_location === 'start' || za.chunk_key_encoding.name !== 'default') throw new Error('this strip is stored in a way that this page cannot read');
  return { shape: za.shape.slice(-3), chunks: chunks.slice(-3), files: 'c/0/0/', shard: outer.slice(-3).map((n, a) => n / chunks[chunks.length - 3 + a]) };
}

/** where a strip lies as its file states it (um, z y x), or null when it gives none. For one with a correction the place before it, as slabs use it; `alone`: the corrected one, where the viewer puts a single strip */
export async function statedPlace(id, alone = false) {
  const { levels, before } = describe(await about(S3 + id));
  return levels && (alone || !before ? levels[0] : before).tr;
}

const abortError = (signal) => (signal && signal.reason instanceof Error ? signal.reason : Object.assign(new Error('aborted'), { name: 'AbortError' }));
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms), onAbort = () => { clearTimeout(t); reject(abortError(signal)); };
  signal.addEventListener('abort', onAbort, { once: true });
});
// One memory budget for the chunk caches of every open zarr, strips and the strips of stitched slabs alike (security review #26,
// L2: each strip's cache could reach 700 MB): least recently used chunks go first, whichever zarr holds them. `max`: each page sets its own
// (packages/core/src/memory.ts, issue #406). `onshort`: called when the device has no more memory; `max` never goes below `least` then.
export const CHUNK_CACHE = { max: 200e6, least: 32e6, bytes: 0, lru: new Map(), onshort: () => {}, freed: -Infinity };
/** whether a read failed because the device has no more memory: as Safari and Firefox say it, and as Chrome does */
export const outOfMemory = (e) => /out of memory|allocation failed/i.test(String(e && e.message));
/** Memory is short: the cache is emptied and holds half as much from now on. Many reads fail together, which counts once. `tell`: false when the page knows it already */
export function freeChunks(tell = true) {
  const C = CHUNK_CACHE, now = performance.now(), again = now - C.freed < 5000;
  for (const e of C.lru.values()) if (e.z.cache.delete(e.key)) e.z.bytes -= e.n;
  C.lru.clear(); C.bytes = 0; if (again) return;
  C.freed = now; C.max = Math.max(C.least, C.max / 2); if (tell) C.onshort();
}
let zarrSerial = 0;
function cacheTouch(z, key, n) {                                                 // n: bytes of a chunk just added (0: a hit, only moved to the end)
  const C = CHUNK_CACHE, k = z.uid + '/' + key, e = C.lru.get(k);
  if (e) { C.lru.delete(k); C.lru.set(k, e); if (!n) return; C.bytes -= e.n; }
  if (!n) return;
  C.lru.set(k, { z, key, n }); C.bytes += n;
  for (const [k2, e2] of C.lru) { if (C.bytes <= C.max) break; C.lru.delete(k2); C.bytes -= e2.n; if (e2.z.cache.delete(e2.key)) e2.z.bytes -= e2.n; }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class Zarr {
  static reads = READS;                    // for other files of the page: a browser can have an older copy of this one for some minutes, and an import that it lacks would stop them
  static retryDelays = [250, 750, 2000];   // ms before each retry of a failed chunk fetch
  static quietLimit = 60000;               // ms without anything from the archive until a read is given up, and tried again (READS)
  static smallLimit = 300000;              // ms from the first byte until a small file or a list is given up, also when something still comes
  static cacheTime = 200;                  // ms: an answer that takes no longer can come from the browser's cache (READS)
  static newsLimit = 20000;                // ms without news from the archive until the page names the strips that still wait for a clear answer (shell.js): on a slow connection the listings wait behind the image
  /** `keep` false: the chunks are not kept, neither here nor in the cache that all zarrs share (small pictures, issue #407) */
  constructor(id, keep = true) {
    if (!UUID.test(String(id))) throw new Error(`not a DANDI zarr id: ${String(id).slice(0, 60)}`);   // ids come from links: never a path (security review #26, L2)
    this.stat = { inflight: 0, chunks: 0, bytes: 0 }; this.base = S3 + id; this.uid = ++zarrSerial; this.cache = new Map(); this.bytes = 0; this.net = 0; this.inflight = new Map(); this.indexes = new Map(); this.keep = keep;
  }
  /** `ends`: read the finest and the coarsest level only (3 small files, not 8), enough for where a strip lies; the levels between stay empty. 'top': the coarsest only (2 files), enough for a small picture */
  async init(ends = false, later, signal) {   // later, signal: as for meta
    try { await this._init(ends, later, signal); } catch (e) { if (e.lacks) lacking.set(this.base.slice(S3.length), e.lacks); throw e; }
  }
  async _init(ends, later, signal) {
    const { v, levels: ds, before, was, filled } = describe(await about(this.base, later, signal));
    if (!ds) throw Object.assign(new Error('the archive gives no voxel size and position for this strip'), { lacks: 'place' });
    this.finest = ds[0].sp;   // its voxel size, known without the finest level itself
    this.before = before; this.was = was; this.filled = filled; const id = this.base.slice(S3.length); if (was.length && !replaced.has(id)) replaced.set(id, { was, filled });
    this.levels = await Promise.all(ds.map(async (d, l) => {
      if (ends && l < ds.length - 1 && (l > 0 || ends === 'top')) return null;
      return { ...d, ...layout(await meta(`${this.base}/${d.path}/${v === 3 ? 'zarr.json' : '.zarray'}`, later, signal), v) };
    }));
    this.top = this.levels.length - 1;
  }
  // A strip whose file carries its correction lies at the corrected place. In a slab all strips are laid out as they were stated, and StripJoin (packages/core/src/join.ts) moves
  // them. So a slab takes the stated numbers here, and `placed` keeps the corrected ones, which StripJoin uses in place of the table's: no correction is applied twice.
  inSlab() {
    const { before, finest } = this; if (!before || this.placed) return;
    this.placed = { at: this.levels.find(Boolean).tr, h: finest[1], filled: this.filled }; this.finest = before.sp;
    const times = (q) => (Math.abs(q - Math.round(q)) < 1e-9 ? Math.round(q) : q);   // without the rounding error of the division
    this.levels = this.levels.map((L) => L && { ...L, sp: L.sp.map((v, a) => times(v / finest[a]) * before.sp[a]), tr: before.tr });
  }
  // Whether the archive holds all of this strip: 'all', 'part', or 'none' (metadata without any image); null when its answers do not tell
  // (not a listing, or not a whole one). From one listing of its three coarsest levels, some 60 chunks: whole strips have every one of them, and all
  // strips that lack a level lack some of them (3,873 strips checked, issue #273). A strip that lacks only finer chunks is not found. It fails
  // when there is no answer. One listing at a time; `signal`: stops asking; `delays`: as `listing` for meta
  async held(signal, delays = Zarr.retryDelays) {
    const from = Math.max(0, this.levels.length - 3), root = `zarr/${this.base.slice(S3.length)}/`, levels = this.levels.slice(from);
    const list = async (q) => {
      const t = await meta(`${new URL(S3).origin}/?${new URLSearchParams({ 'list-type': '2', ...q })}`, null, signal, delays).catch((e) => { if (e.lacks) return ''; throw e; });
      const n = t.match(/<KeyCount>(\d+)</), keys = [...t.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1].slice(root.length));
      return n && +n[1] === keys.length && (q['max-keys'] || !/<IsTruncated>true/.test(t)) ? keys : null;
    };
    const keys = await list({ prefix: root, 'start-after': `${root}${levels[0].path}/` }); if (!keys) return null;
    const n = levels.map((L) => keys.filter((k) => k.startsWith(`${L.path}/${L.files || '0/0/'}`)).length);
    if (levels.every((L, i) => n[i] >= L.shape.reduce((a, v, k) => a * Math.ceil(v / (L.chunks[k] * (L.shard ? L.shard[k] : 1))), 1))) return 'all';
    if (n.some(Boolean)) return 'part';
    let clear = true;
    for (const L of this.levels.slice(0, from)) { const some = await list({ 'max-keys': '1', prefix: `${root}${L.path}/${(L.files || '0/').slice(0, 2)}` }); if (some && some.length) return 'part'; clear &&= !!some; }   // one with a chunk is enough
    return clear ? 'none' : null;
  }
  // `signal` (optional): this caller stops waiting (rejects with an AbortError) when it fires; the shared fetch itself stops, and
  // stops retrying, once no caller is waiting for it any more. `part`: as for unpackChunk, only where chunks are not kept
  chunk(l, cz, cy, cx, signal, part) {
    const key = `${l}/${cz}/${cy}/${cx}${part ? `:${part}` : ''}`, hit = this.cache.get(key);
    if (hit) { this.cache.delete(key); this.cache.set(key, hit); cacheTouch(this, key, 0); return Promise.resolve(hit); }
    return this._shared(key, signal, (stop) => this._load(key, l, cz, cy, cx, stop, part));
  }
  _shared(key, signal, load) {
    let e = this.inflight.get(key);
    if (!e) {
      const ctl = new AbortController();
      e = { ctl, n: 0 };
      this.stat.inflight++;
      e.p = load(ctl.signal).finally(() => { this.stat.inflight--; if (this.inflight.get(key) === e) this.inflight.delete(key); });
      e.p.catch(() => {});                                                      // waiters handle the rejection
      this.inflight.set(key, e);
    }
    return this._wait(key, e, signal);
  }
  _wait(key, e, signal) {
    e.n++;
    return new Promise((resolve, reject) => {
      let done = false;
      const leave = () => { if (done) return false; done = true; signal && signal.removeEventListener('abort', onAbort); return true; };
      const onAbort = () => {
        if (!leave()) return;
        if (--e.n === 0) { if (this.inflight.get(key) === e) this.inflight.delete(key); e.ctl.abort(); }   // nobody wants it: stop fetching and retrying
        reject(abortError(signal));
      };
      if (signal) { if (signal.aborted) return onAbort(); signal.addEventListener('abort', onAbort); }
      e.p.then((v) => { if (leave()) { e.n--; resolve(v); } }, (err) => { if (leave()) { e.n--; reject(err); } });
    });
  }
  // Where a chunk is in its shard: { url, range }, or null when it is not stored. The index stands at the end of the shard: 16 bytes for each chunk, first byte and length. It is kept: 50 kB for a shard of level 0
  async _inShard(l, at, signal) {
    const L = this.levels[l], S = at.map((v, a) => Math.floor(v / L.shard[a])), url = `${this.base}/${L.path}/${L.files}${S.join('/')}`, key = `${l}/index/${S.join('/')}`, size = 16 * L.shard[0] * L.shard[1] * L.shard[2];
    let index = this.indexes.get(key);
    if (index === undefined) {
      index = await this._shared(key, signal, (stop) => this._tries(key, l, stop, async (get) => { const b = await get(url, `bytes=-${size + 4}`); if (b && b.length !== size + 4) throw new Error('the index of a shard is cut off'); return { b }; }));
      index = index.b && new DataView(index.b.buffer, index.b.byteOffset, size); this.indexes.set(key, index);
    }
    if (!index) return null;
    const [z, y, x] = at.map((v, a) => v % L.shard[a]), o = 16 * ((z * L.shard[1] + y) * L.shard[2] + x), from = index.getBigUint64(o, true), n = index.getBigUint64(o + 8, true);
    return from === 2n ** 64n - 1n && n === from ? null : { url, range: `bytes=${from}-${from + n - 1n}` };
  }
  async _load(key, l, cz, cy, cx, signal, part) {
    // a chunk the store does not have (404, or 403 from S3 for a missing key, after the retries below) is all 0 = no data, and is
    // cached. Any other failure (network error, 5xx, bad payload) is retried with backoff and, if it still fails, rejects (as a
    // transient error): it is never read as no data, because a transient failure in one viewer would then change what a Python
    // layer computes there (issue #211). The backoff sleeps outside the limiter, so an outage does not hold the read slots.
    const L = this.levels[l], n = L.chunks[0] * L.chunks[1] * L.chunks[2];
    const at = L.shard ? await this._inShard(l, [cz, cy, cx], signal) : { url: `${this.base}/${L.path}/${L.files || '0/0/'}${cz}/${cy}/${cx}` };
    const arr = !at ? new Uint16Array(n) : await this._tries(key, l, signal, async (get, last) => {
      const buf = await get(at.url, at.range); return buf ? UNPACK.unpack(buf, n, { level: l, signal, here: last, part }) : new Uint16Array(n);   // its place in the line is free meanwhile; at the last try the page does it, whatever fails in a worker
    });
    const has = this.cache.get(key); if (has) return has;                       // given up at the last moment and read again meanwhile: counted once
    if (this.keep) { this.cache.set(key, arr); this.bytes += arr.byteLength; cacheTouch(this, key, arr.byteLength); }
    this.stat.chunks++; this.stat.bytes = this.net;
    return arr;
  }
  /** what `work(get, last)` makes of what it reads, tried again as said above. get(url, range): the bytes of a file or of a part of it, or null when it is not there */
  async _tries(key, l, signal, work) {
    const d = Zarr.retryDelays;
    let out, err, silent = 0;                                                     // a read that gets no answer is tried once more, not three times: each try takes a minute (#442)
    for (let t = 0; t <= d.length && !out && silent < 2; t++) {
      if (signal.aborted) throw abortError(signal);
      if (t) await sleep(d[t - 1], signal);
      const get = (url, range) => LINE.go(l, () => READS.go(signal, async (stop, came) => {
        const r = await fetch(url, { signal: stop, ...(this.keep ? {} : { priority: 'low' }), ...(range ? { headers: { range }, cache: 'no-store' } : {}) }); came();   // the image on screen goes before a small picture. Parts of one file: a browser's cache would let only one of them load at a time
        if (r.status === 404) return null;
        if (r.status === 403) { if (t >= Math.min(2, d.length)) return null; throw new Error('HTTP 403'); }   // S3 answers 403 for a missing key; a transient 403 is retried first
        if (!r.ok || (range && r.status !== 206)) throw new Error(`HTTP ${r.status}`);   // never a whole shard: it can have 5 GB
        const buf = await bytesOf(r, came); this.net += buf.length;
        return buf;
      }, { behind: !this.keep }), signal);
      try { out = await work(get, t === d.length); } catch (e) { if (signal.aborted) throw abortError(signal); err = e; if (e.silent) silent++; if (outOfMemory(e)) freeChunks(); }
    }
    if (!out) { const e = new Error(`zarr: could not read chunk ${key} of ${this.base} (${err && err.message})`); e.transient = true; throw e; }
    return out;
  }
  // log(I+1) crop as Float32Array [z0,z1)x[y0,y1)x[x0,x1). `valid` (optional Uint8Array of the same length) is set to 1 where
  // the voxel holds data: a raw value of 0 is no data (chunks missing from the store read as 0, and the strips pad with 0; the
  // camera offset keeps real voxels above 0), so it stays 0 there.
  async crop(l, z0, z1, y0, y1, x0, x1, valid, signal) {
    const out = new Float32Array((z1 - z0) * (y1 - y0) * (x1 - x0));
    await this._rows(l, z0, z1, y0, y1, x0, x1, signal, (data, src, dst, n) => {
      if (valid) for (const e = dst + n; dst < e; src++, dst++) { const r = data[src]; out[dst] = Math.log(r + 1); if (r !== 0) valid[dst] = 1; }
      else for (const e = dst + n; dst < e;) out[dst++] = Math.log(data[src++] + 1);
    });
    return out;
  }
  // the stored counts of the same box, Uint16Array
  async counts(l, z0, z1, y0, y1, x0, x1, signal) {
    const out = new Uint16Array((z1 - z0) * (y1 - y0) * (x1 - x0));
    await this._rows(l, z0, z1, y0, y1, x0, x1, signal, (data, src, dst, n) => out.set(data.subarray(src, src + n), dst));
    return out;
  }
  // read the chunks under a box, and hand over each piece of a row as its chunk comes, so that none is held for the others: put(chunk, offset in it, offset in the box, length)
  async _rows(l, z0, z1, y0, y1, x0, x1, signal, put) {
    const L = this.levels[l], [cz, cy, cx] = L.chunks;
    const jobs = [], seen = signal && PARTS.get(signal);
    for (let a = Math.floor(z0 / cz); a <= Math.floor((z1 - 1) / cz); a++)
      for (let b = Math.floor(y0 / cy); b <= Math.floor((y1 - 1) / cy); b++)
        for (let c = Math.floor(x0 / cx); c <= Math.floor((x1 - 1) / cx); c++) {
          const zs = Math.max(z0, a * cz), ze = Math.min(z1, (a + 1) * cz), plane = cy * cx, part = this.keep ? undefined : [(zs - a * cz) * plane, (ze - a * cz) * plane];
          if (seen) seen(0, 1);
          jobs.push(this.chunk(l, a, b, c, signal, part).then((data) => {
            if (seen) seen(1, 0);
            const ys = Math.max(y0, b * cy), ye = Math.min(y1, (b + 1) * cy),
              xs = Math.max(x0, c * cx), xe = Math.min(x1, (c + 1) * cx);
            for (let z = zs; z < ze; z++) for (let y = ys; y < ye; y++) {
              put(data, ((z - a * cz) * cy + (y - b * cy)) * cx + (xs - c * cx), ((z - z0) * (y1 - y0) + (y - y0)) * (x1 - x0) + (xs - x0), xe - xs);
            }
          }));
        }
    const got = await Promise.allSettled(jobs), bad = got.filter((g) => g.status === 'rejected');
    if (signal && signal.aborted) throw abortError(signal);
    if (bad.length) throw Object.assign(new Error(`could not read ${bad.length} chunk${bad.length > 1 ? 's' : ''} (${bad[0].reason && bad[0].reason.message}); try again`), { transient: true });
  }
}



// A slab = several strips (chunks) stacked along y with ~0.8 mm overlap; each zarr stores its physical translation (um).
// Slab places every strip by that translation (what Neuroglancer does with a multi-source layer), blends overlaps with a
// feathered average along y, and exposes the same interface as Zarr (levels, top, crop, stat, net, bytes, base).
export class Slab {
  constructor(ids, keep = true) { this.members = ids.map((id) => new Zarr(id, keep)); this.base = `slab:${ids[0]}+${ids.length}`; this.ids = ids; }
  get stat() { const t = { inflight: 0, chunks: 0, bytes: 0 }; for (const m of this.members) { t.inflight += m.stat.inflight; t.chunks += m.stat.chunks; t.bytes += m.stat.bytes; } return t; }
  get net() { return this.members.reduce((a, m) => a + m.net, 0); }
  get bytes() { return this.members.reduce((a, m) => a + m.bytes, 0); }
  async init(ends = false, later) {   // as for Zarr.init
    // a strip the archive does not hold completely is left out; any other failure fails the slab
    const got = await Promise.allSettled(this.members.map((m) => m.init(ends, later))), bad = got.find((g) => g.status === 'rejected' && !(g.reason && g.reason.lacks));
    if (bad) throw bad.reason;
    const has = (_, i) => got[i].status === 'fulfilled';
    if (!got.some((g) => g.status === 'fulfilled')) throw new Error(this.members.length > 1 ? 'the archive has no strip of this slab that can be placed' : got[0].reason.message);
    this.lacks = this.ids.filter((_, i) => !has(_, i)); this.members = this.members.filter(has); this.ids = this.ids.filter(has);
    this.listed = this.ids;   // also the strips left out below: a volume id names these, so that joined() can bring back the ones whose place is known
    for (const m of this.members) m.inSlab();
    const sizes = this.members.map((m) => (m.levels[0] ? m.levels[0].sp : m.finest)), size = agreedSize(sizes);   // places (tr) are stated in um and hold
    if (size) { const m = this.members[size.strip]; resized.set(this.ids[size.strip], { said: sizes[size.strip], used: size.used }); for (const L of m.levels) if (L) L.sp = L.sp.map((v, a) => v * size.used[a]); }
    // A strip that covers most of an earlier strip's y-range is a re-acquisition, not a neighbour (neighbours overlap ~10%):
    // averaging two scans with different illumination makes a band, so keep the first and list the rest as dropped. For 42 images the archive states other parts of the slab there; joined() shows those where they belong.
    const top0 = this.members[0].levels[this.members[0].levels.length - 1], yr = (m) => { const L = m.levels[m.levels.length - 1]; return [L.tr[1], L.tr[1] + L.shape[1] * L.sp[1]]; };
    const keep = [], dropped = [];
    this.members.forEach((m, i) => {
      const [a0, a1] = yr(m), dup = keep.find((k) => { const [b0, b1] = yr(this.members[k]); return Math.min(a1, b1) - Math.max(a0, b0) > 0.5 * Math.min(a1 - a0, b1 - b0); });
      (dup === undefined ? keep : dropped).push(i);
    });
    keep.sort((a, b) => yr(this.members[a])[0] - yr(this.members[b])[0]);   // seams pair each strip with the one above it
    this.dropped = dropped.map((i) => this.ids[i]); this.spare = dropped.map((i) => this.members[i]); this.members = keep.map((i) => this.members[i]); this.ids = keep.map((i) => this.ids[i]); void top0;
    const nl = Math.min(...this.members.map((m) => m.levels.length)); this.top = nl - 1; this.levels = [];
    for (let l = 0; l < nl; l++) {
      if (this.members.some((m) => !m.levels[l])) { this.levels.push(null); continue; }
      const sp = this.members[0].levels[l].sp, org = [0, 1, 2].map((a) => Math.min(...this.members.map((m) => m.levels[l].tr[a])));
      const end = [0, 1, 2].map((a) => Math.max(...this.members.map((m) => m.levels[l].tr[a] + m.levels[l].shape[a] * sp[a])));
      const offs = this.members.map((m) => [0, 1, 2].map((a) => Math.round((m.levels[l].tr[a] - org[a]) / sp[a])));
      this.levels.push({ path: 'slab', shape: [0, 1, 2].map((a) => Math.ceil((end[a] - org[a]) / sp[a])), chunks: [1, 256, 256], sp, origin: org, offs });
    }
    this.seamOn = false;   // the former seam correction (setSeams), only for links that name it: the page offers even illumination now (#236)
    this.field = null;     // even illumination, see even()
    this.join = null;      // corrected places of the strips, see joined()
  }
  // The same slab with even illumination (issue #236): `field` is an EvenField (illumination.js) that knows every strip. It shares
  // this slab's strips and their chunk cache. Values differ as Python's allineate.illumination.apply says; no data stays no data.
  even(field) { const z = Object.create(this); z.field = field; z.seamOn = false; return z; }
  // The grid also has room for the strips at corrected places. The page calls this for the stated places too, so that labels, runs and links have one grid for both.
  // The grid starts at the slab's zero point, from which shapes, links and the MRI are placed. A strip with room for missing camera images can begin before it (#692): then the grid starts
  // earlier along x, at `start` (z, y, x; 0 or less, in voxels of the level), and the zero point stays. A box that is read counts from the start of the grid.
  // `frame`: from where to where the viewer shows the slab, counted from the zero point: every strip whole. At no level less than at the finest, whose ends Neuroglancer uses for all. It is a little more than the grid where corrected places lie before the zero point.
  widen(join) {
    for (const { id, um } of join.other) { const r = replaced.get(id); if (r) r.moved = um; }
    const end = join.end, f = 2 ** this.top, fine = join.reach(0), x0 = join.strips.some((s) => s.placed && s.placed.filled) ? Math.min(0, Math.floor(fine.from[2] / f) * f) : 0;
    this.levels = this.levels.map((L, l) => {
      if (!L) return L; const { from, to } = join.reach(l), had = L.start || [0, 0, 0], start = [0, 0, x0 / 2 ** l];
      const stop = L.shape.map((n, a) => Math.max(n + had[a], Math.ceil(end[a] / 2 ** l), a === 2 && x0 < 0 ? to[a] : 0));
      return { ...L, start, shape: stop.map((n, a) => n - start[a]), offs: L.offs.map((o) => o.map((v, a) => v + had[a] - start[a])), frame: { from: start.map((v, a) => Math.min(v, from[a], Math.floor(fine.from[a] / 2 ** l))), to: stop.map((v, a) => Math.max(v, to[a], Math.ceil(fine.to[a] / 2 ** l))) } };
    });
    return this;
  }
  // The same slab with its strips joined (issue #295): `join` is a StripJoin (packages/core/src/join.ts) made for it. Strips lie at corrected places, and
  // where two overlap the sharper one is shown, with one brightness at the cut. Alone or with even(); it shares the strips and their chunk cache.
  // `own`: every voxel is the stored value of one strip, not mixed and without the change of brightness (for models and Python).
  // Its grid is that of the stated one after widen().
  joined(join, own = false) {
    const z = Object.create(this), member = new Map([...this.members.entries()].map(([i, m]) => [this.ids[i], m]).concat((this.dropped || []).map((id, i) => [id, this.spare[i]])));
    z.join = join; z.joinOwn = own; z.seamOn = false; z.ids = join.strips.map((s) => s.id); z.members = z.ids.map((id) => member.get(id));   // also a strip left out above, when its place is known
    return z.widen(join);
  }
  // Counts of a box of the joined slab, not rounded, 0 = no data. Each strip is read once, for the rows it is shown in, and its voxels
  // are moved whole; two strips are mixed only in the few rows around a cut. Where the strip on screen has no data, the other fills in.
  async _joined(level, z0, z1, y0, y1, x0, x1, signal) {
    const from = (this.levels[level].start || [0, 0, 0])[2]; x0 += from; x1 += from;   // StripJoin counts from the zero point
    const J = this.join, w = x1 - x0, h = y1 - y0, d = z1 - z0, out = new Float32Array(d * h * w), n = this.members.length;
    const own = this.joinOwn, shown = own && Array.from({ length: h }, (_, y) => J.stripAt(level, y0 + y));
    const share = Array.from({ length: n }, (_, i) => Float32Array.from({ length: h }, (_, y) => (own ? (shown[y] === i ? 1 : 0) : J.share(i, level, y0 + y))));
    // strip i's values for the rows that `want` names, in one box of the strip, or null: rows [y in the box, shift, part of the strip]; za to xb: the part of the box
    const read = async (i, want, za = z0, zb = z1, xa = x0, xb = x1) => {
      const m = this.members[i], sh = m.levels[level].shape, rows = []; let b = null;
      for (let y = 0; y < h; y++) {
        if (!want(y)) continue;
        const s = J.shift(i, level, y0 + y), r = y0 + y - s[1], a = [Math.max(0, za - s[0]), Math.min(sh[0], zb - s[0]), r, r + 1, Math.max(0, xa - s[2]), Math.min(sh[2], xb - s[2])];
        if (r < 0 || r >= sh[1] || a[1] <= a[0] || a[5] <= a[4]) continue;
        rows.push([y, s, a]); b = b ? b.map((v, k) => (k % 2 ? Math.max(v, a[k]) : Math.min(v, a[k]))) : a;
      }
      if (!b) return null;
      const raw = await m.counts(level, ...b, signal);
      return { i, rows, b, v: this.field && this.field.knows(this.ids[i]) ? this.field.corrected(this.ids[i], m.levels[level].sp, b, raw) : raw };
    };
    // a strip's rows into the box: how(y) 0 as they are, 1 mixed (logs, by share), 2 only where there is no data yet
    const place = (g, how) => {
      const ny = g.b[3] - g.b[2], nx = g.b[5] - g.b[4], v = g.v;
      for (const [y, s, a] of g.rows) {
        const k = own ? 1 : J.gain(g.i, level, y0 + y, !!this.field), kind = how(y), q = share[g.i][y], len = a[5] - a[4];
        for (let z = a[0]; z < a[1]; z++) {
          let src = ((z - g.b[0]) * ny + (a[2] - g.b[2])) * nx + (a[4] - g.b[4]), dst = ((z + s[0] - z0) * h + y) * w + (a[4] + s[2] - x0);
          for (const e = src + len; src < e; src++, dst++) {
            const c = v[src]; if (!(c > 0)) continue;
            const m = c * k < 1 ? 1 : c * k;                                     // a voxel with data never reads as none
            if (kind === 0) out[dst] = m; else if (kind === 1) { out[dst] += q * Math.log(m + 1); sum[dst] += q; } else if (out[dst] === 0) out[dst] = m;
          }
        }
      }
    };
    const got = await Promise.all(this.members.map((_, i) => read(i, (y) => share[i][y] > 0)));
    const mixed = Uint8Array.from({ length: h }, (_, y) => (share.some((s) => s[y] > 0 && s[y] < 1) ? 1 : 0)), any = mixed.includes(1), sum = any ? new Float32Array(out.length) : null;
    for (const g of got) if (g) place(g, (y) => mixed[y]);
    if (any) for (let y = 0; y < h; y++) if (mixed[y]) for (let z = 0; z < d; z++) for (let o = (z * h + y) * w, e = o + w; o < e; o++) if (sum[o] > 0) out[o] = Math.exp(out[o] / sum[o]) - 1;
    // no data in the strip on screen: another one may have it. Only the part of the box that holds such voxels is read. Strips without a known place come last.
    const holes = new Uint8Array(h); let za = d, zb = 0, xa = w, xb = 0;
    for (let z = 0, o = 0; z < d; z++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++, o++) if (out[o] === 0) { holes[y] = 1; if (z < za) za = z; if (z >= zb) zb = z + 1; if (x < xa) xa = x; if (x >= xb) xb = x + 1; }
    if (zb) for (const g of await Promise.all([...J.order, ...this.members.keys()].filter((i, k, a) => a.indexOf(i) === k).map((i) => read(i, (y) => holes[y] && share[i][y] === 0, z0 + za, z0 + zb, x0 + xa, x0 + xb)))) if (g) place(g, () => 2);
    return out;
  }
  async setSeams(on, signal) { if (on && !this.seam) await this._seams(signal); this.seamOn = !!on; }
  // Local seam correction: for each neighbouring pair (A above B) estimate the smooth log-intensity difference field
  // D(y, x) = log B - log A inside their overlap (z-averaged over tissue voxels, normalised Gaussian smoothing) at a coarse level.
  // crop() removes D from B inside the overlap with a taper that is 1 where the overlap starts and 0 where it ends: strip
  // interiors are never touched, so nothing accumulates along the chain. (Measured on LEC: seam score 1.59 -> 1.22; neutral on YO/NN.)
  async _seams(signal) {
    const l = this.top, L = this.levels[l], seam = new Map();   // assigned to this.seam only when every pair succeeded
    const blur = (arr, R, C, sy, sx) => {   // separable Gaussian with edge clamping
      const k = (sg) => { const r = Math.max(1, Math.ceil(3 * sg)), w = []; let t = 0; for (let i = -r; i <= r; i++) { const v = Math.exp(-0.5 * (i / sg) ** 2); w.push(v); t += v; } return { r, w: w.map((v) => v / t) }; };
      const ky = k(sy), kx = k(sx), tmp = new Float32Array(R * C), out = new Float32Array(R * C);
      for (let y = 0; y < R; y++) for (let x = 0; x < C; x++) { let a = 0; for (let i = -kx.r; i <= kx.r; i++) a += kx.w[i + kx.r] * arr[y * C + Math.min(C - 1, Math.max(0, x + i))]; tmp[y * C + x] = a; }
      for (let y = 0; y < R; y++) for (let x = 0; x < C; x++) { let a = 0; for (let i = -ky.r; i <= ky.r; i++) a += ky.w[i + ky.r] * tmp[Math.min(R - 1, Math.max(0, y + i)) * C + x]; out[y * C + x] = a; }
      return out;
    };
    for (let i = 1; i < this.members.length; i++) {
      const A = i - 1, B = i, shA = this.members[A].levels[l].shape, shB = this.members[B].levels[l].shape, oA = L.offs[A], oB = L.offs[B];
      const ya0 = oB[1], ya1 = oA[1] + shA[1], x0 = Math.max(oA[2], oB[2]), x1 = Math.min(oA[2] + shA[2], oB[2] + shB[2]);
      let z0 = Math.max(oA[0], oB[0]), z1 = Math.min(oA[0] + shA[0], oB[0] + shB[0]);
      if (ya1 - ya0 < 2 || x1 - x0 < 4 || z1 <= z0) continue;
      const zc = (z0 + z1) >> 1; z0 = Math.max(z0, zc - 16); z1 = Math.min(z1, zc + 17);
      const R = ya1 - ya0, C = x1 - x0, nz = z1 - z0;
      const [a, b] = await Promise.all([this.members[A].crop(l, z0 - oA[0], z1 - oA[0], ya0 - oA[1], ya1 - oA[1], x0 - oA[2], x1 - oA[2], undefined, signal), this.members[B].crop(l, z0 - oB[0], z1 - oB[0], ya0 - oB[1], ya1 - oB[1], x0 - oB[2], x1 - oB[2], undefined, signal)]);
      const dm = new Float32Array(R * C), mm = new Float32Array(R * C), thr = Math.log(51);
      for (let z = 0; z < nz; z++) for (let i2 = 0; i2 < R * C; i2++) { const p = z * R * C + i2; if (a[p] > thr && b[p] > thr) { dm[i2] += b[p] - a[p]; mm[i2] += 1; } }
      const sy = Math.max(1, R / 6), sx = 12, num = blur(dm, R, C, sy, sx), den = blur(mm, R, C, sy, sx), D = new Float32Array(R * C);
      for (let q = 0; q < R * C; q++) D[q] = den[q] > 2 ? num[q] / den[q] : 0;
      seam.set(B, { lvl: l, y0: ya0, x0, rows: R, cols: C, D });
    }
    this.seam = seam;
  }
  _seamCorrection(i, level, b) {   // plane (dy x dx) to subtract from member i's crop inside its top overlap, or null
    const sm = this.seamOn && this.seam && this.seam.get(i); if (!sm) return null;
    const o = this.levels[level].offs[i], f = 2 ** (sm.lvl - level), dy = b[3] - b[2], dx = b[5] - b[4], plane = new Float32Array(dy * dx); let any = false;
    for (let y = 0; y < dy; y++) {
      const gy = (b[2] + y + o[1] + 0.5) / f - sm.y0; if (gy < 0 || gy >= sm.rows) continue;
      const tt = Math.min(1, Math.max(0, gy / sm.rows)), taper = 1 - tt * tt * (3 - 2 * tt), yy = Math.min(sm.rows - 1, Math.max(0, gy - 0.5)), y0 = Math.floor(yy), y1 = Math.min(sm.rows - 1, y0 + 1), fy = yy - y0;
      for (let x = 0; x < dx; x++) {
        const gx = (b[4] + x + o[2] + 0.5) / f - sm.x0; if (gx < 0 || gx >= sm.cols) continue;
        const xx = Math.min(sm.cols - 1, Math.max(0, gx - 0.5)), x0 = Math.floor(xx), x1 = Math.min(sm.cols - 1, x0 + 1), fx = xx - x0, C = sm.cols;
        const d = (1 - fy) * ((1 - fx) * sm.D[y0 * C + x0] + fx * sm.D[y0 * C + x1]) + fy * ((1 - fx) * sm.D[y1 * C + x0] + fx * sm.D[y1 * C + x1]);
        plane[y * dx + x] = d * taper; any = true;
      }
    }
    return any ? plane : null;
  }
  // The box as 16-bit counts, what the viewer shows. Rows that only one strip covers need no blend, so they skip the logarithms;
  // rows where strips overlap go through crop(), and so does a slab with the former seam correction.
  async counts(level, z0, z1, y0, y1, x0, x1, signal) {
    const L = this.levels[level], w = x1 - x0, h = y1 - y0, out = new Uint16Array((z1 - z0) * h * w), jobs = [];
    if (this.join) { const v = await this._joined(level, z0, z1, y0, y1, x0, x1, signal); for (let i = 0; i < v.length; i++) { const c = v[i] + 0.5; out[i] = c > 65535 ? 65535 : c; } return out; }
    const spans = this.members.map((m, i) => [L.offs[i][1], L.offs[i][1] + m.levels[level].shape[1]]);
    const cuts = [...new Set([y0, y1, ...spans.flat().filter((y) => y > y0 && y < y1)])].sort((a, b) => a - b);
    for (let c = 0; c + 1 < cuts.length; c++) {
      const a = cuts[c], b = cuts[c + 1], here = spans.flatMap(([s, e], i) => (s < b && e > a ? [i] : []));
      if (here.length === 1 && !this.seamOn) jobs.push(this._one(here[0], level, [z0, z1, a, b, x0, x1], signal, out, (a - y0) * w, h * w));
      else if (here.length) jobs.push(this.crop(level, z0, z1, a, b, x0, x1, undefined, signal).then((v) => {
        for (let z = 0, k = 0; z < z1 - z0; z++) for (let o = z * h * w + (a - y0) * w, e = o + (b - a) * w; o < e; o++, k++) out[o] = Math.max(0, Math.min(65535, Math.round(Math.exp(v[k]) - 1)));
      }));
    }
    await Promise.all(jobs);
    return out;
  }
  // Read the whole coarsest level at planes [z0, z1) into the chunk cache, so that zooming out has a picture at once: some 60 chunks,
  // half a megabyte, for the largest slab.
  async preview(z0, z1) {
    const l = this.top, L = this.levels[l], jobs = [];
    this.members.forEach((m, i) => {
      const { shape: s, chunks: c } = m.levels[l], o = this.join ? this.join.shift(i, l, L.shape[1] >> 1)[0] : L.offs[i][0], near = this.join ? 1 : 0;   // joined: the place in depth changes a little along y
      const a = Math.max(0, z0 - o - near), b = Math.min(s[0], z1 - o + near);
      for (let z = Math.floor(a / c[0]); z * c[0] < b; z++) for (let y = 0; y * c[1] < s[1]; y++) for (let x = 0; x * c[2] < s[2]; x++) jobs.push(m.chunk(l, z, y, x));
    });
    await Promise.all(jobs);
  }
  // strip i's counts of a box of the slab, written to `out` from `start` on; `plane`: values per z in it
  async _one(i, level, [z0, z1, y0, y1, x0, x1], signal, out, start, plane) {
    const m = this.members[i], o = this.levels[level].offs[i], sh = m.levels[level].shape, w = x1 - x0;
    const b = [Math.max(0, z0 - o[0]), Math.min(sh[0], z1 - o[0]), y0 - o[1], y1 - o[1], Math.max(0, x0 - o[2]), Math.min(sh[2], x1 - o[2])];
    if (b[1] <= b[0] || b[5] <= b[4]) return;
    const raw = await m.counts(level, ...b, signal), v = this.field ? this.field.corrected(this.ids[i], m.levels[level].sp, b, raw) : raw, n = b[5] - b[4];
    for (let z = b[0], k = 0; z < b[1]; z++) for (let y = b[2]; y < b[3]; y++) {
      let d = start + (z + o[0] - z0) * plane + (y - b[2]) * w + (b[4] + o[2] - x0);
      if (!this.field) { out.set(v.subarray(k, k + n), d); k += n; } else for (const e = k + n; k < e; k++, d++) { const c = v[k] + 0.5; out[d] = c > 65535 ? 65535 : c; }
    }
  }
  // `valid` (optional Uint8Array, one per voxel): 1 where some strip holds data (outside every strip, and the strips' own raw 0
  // padding, stay 0); see Zarr.crop. With `valid`, a strip's raw-0 voxels also stay out of the blend, so padding does not
  // darken the real data of the strip it overlaps; with even illumination the same (without either, the values are the viewer's, unchanged).
  async crop(level, z0, z1, y0, y1, x0, x1, valid, signal) {
    if (this.join) { const v = await this._joined(level, z0, z1, y0, y1, x0, x1, signal); for (let i = 0; i < v.length; i++) { if (valid && v[i] > 0) valid[i] = 1; v[i] = Math.log(v[i] + 1); } return v; }
    const L = this.levels[level], n = (z1 - z0) * (y1 - y0) * (x1 - x0), out = new Float32Array(n), wsum = new Float32Array(n), skip0 = !!valid || !!this.field;
    const feather = Math.max(2, Math.round(780 / L.sp[1])), jobs = [];
    this.members.forEach((m, i) => {
      const o = L.offs[i], sh = m.levels[level].shape;
      const b = [Math.max(0, z0 - o[0]), Math.min(sh[0], z1 - o[0]), Math.max(0, y0 - o[1]), Math.min(sh[1], y1 - o[1]), Math.max(0, x0 - o[2]), Math.min(sh[2], x1 - o[2])];
      if (b[1] <= b[0] || b[3] <= b[2] || b[5] <= b[4]) return;
      jobs.push((this.field ? m.counts(level, ...b, signal).then((raw) => this.field.correct(this.ids[i], m.levels[level].sp, b, raw))
        : m.crop(level, ...b, undefined, signal)).then((sub) => ({ sub, b, o, sh, i })));
    });
    for (const { sub, b, o, sh, i } of await Promise.all(jobs)) {
      const dz = b[1] - b[0], dy = b[3] - b[2], dx = b[5] - b[4], corr = this._seamCorrection(i, level, b);
      for (let z = 0; z < dz; z++) for (let y = 0; y < dy; y++) {
        const ly = b[2] + y, t = Math.max(0, Math.min(1, Math.min(ly + 1, sh[1] - ly) / feather)), w = t * t * (3 - 2 * t) + 1e-3;   // smoothstep cross-fade
        let src = (z * dy + y) * dx, dst = ((b[0] + o[0] + z - z0) * (y1 - y0) + (ly + o[1] - y0)) * (x1 - x0) + (b[4] + o[2] - x0);
        const cr = corr ? y * dx : -1;
        for (let x = 0; x < dx; x++, src++, dst++) {
          if (skip0) { if (sub[src] === 0) continue; if (valid) valid[dst] = 1; }
          out[dst] += w * (corr ? sub[src] - corr[cr + x] : sub[src]); wsum[dst] += w;
        }
      }
    }
    for (let i = 0; i < n; i++) out[i] = wsum[i] > 0 ? out[i] / wsum[i] : 0;
    return out;
  }
}
