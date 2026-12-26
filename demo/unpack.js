// Unpacking the chunks of a zarr (Blosc with Zstandard) in workers, so that the page answers while a slab opens (issue #329).
// Where no worker can start (Node, a strict page), the page unpacks them itself: the values are the same.
import { bloscDecode } from './blosc.js';
import * as fz from './vendor/fzstd.js';   // fzstd 0.1.1 from npm, bundled by scripts/build.mjs (no CDN: issue #70)

/** the `n` 16-bit values of a packed chunk. `part`: [from, to), the values that are needed; the others may be 0 */
export function unpackChunk(buf, n, part) {
  const raw = bloscDecode(buf, (s, o) => fz.decompress(s, o), ...(part || []).map((v) => 2 * v)), a = new Uint16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1);
  if (a.length !== n) throw new Error(`chunk has ${a.length} values, expected ${n}`);
  return a;
}

const gone = (signal) => (signal.reason instanceof Error ? signal.reason : Object.assign(new Error('aborted'), { name: 'AbortError' }));

/**
 * A few workers that share the work. `start` makes one; `max` is how many there can be. They start with the first chunk. The chunks wait
 * here and not in the workers: the coarsest level goes first, a chunk that nobody wants any more leaves, and `full` says when to stop reading.
 */
export class Unpackers {
  static EACH = 2;                                                              // chunks a worker has at a time: one in work, one ready for it
  constructor(max, start, { quiet = 20000, full = 16 } = {}) {
    this.max = max; this.start = start; this.quiet = quiet; this.most = full;
    this.list = []; this.queue = []; this.serial = 0; this.off = !max; this.paging = false; this.timer = 0;
    this.onstop = (e) => console.warn(e.message);                               // called once, when the workers are given up
    this.onroom = () => {};                                                     // called when a chunk leaves the queue
  }
  /** whether so many chunks of this level or a coarser one wait that no more should be read */
  full(level) { let n = 0; for (const j of this.queue) if (j.level >= level) n++; return n >= this.most; }
  /** The values of a packed chunk; `buf` goes to a worker and cannot be used afterwards. `signal`: the chunk is not wanted any more. `here`: the page does it now. `part`: as for unpackChunk. */
  unpack(buf, n, { level = 0, signal, here = false, part } = {}) {
    return new Promise((resolve, reject) => {
      if (here) return resolve(unpackChunk(buf, n, part));
      if (signal && signal.aborted) return reject(gone(signal));
      const j = { id: ++this.serial, buf, n, level, part }, drop = () => { const at = this.queue.indexOf(j); if (at >= 0) { this.queue.splice(at, 1); this.onroom(); } reject(gone(signal)); };   // one that a worker has is done, and its values are not used
      const end = (f) => (v) => { if (signal) signal.removeEventListener('abort', drop); f(v); };
      j.resolve = end(resolve); j.reject = end(reject); if (signal) signal.addEventListener('abort', drop, { once: true });
      const at = this.queue.findIndex((o) => o.level < level); this.queue.splice(at < 0 ? this.queue.length : at, 0, j);
      this._feed();
    });
  }
  _feed() {
    while (!this.off && this.queue.length) {
      let w; try { w = this._pick(); } catch (e) { this._stop(e); break; }
      if (!w) return;
      const j = this.queue.shift(), { id, buf, n, part } = j; if (!w.jobs.size) w.ticks = 0;
      w.jobs.set(id, j); try { w.port.postMessage({ id, buf, n, part }, [buf.buffer]); this._watch(); } catch (e) { w.jobs.delete(id); j.reject(e); }   // no memory to send it: it is read again, and does not wait for a worker that never got it (#442)
      this.onroom();
    }
    if (this.off) this._page();
  }
  _pick() {   // an idle worker, or a new one while there can be more, or the one with the least to do; null when all have enough
    const w = this.list.reduce((a, b) => (a && a.jobs.size <= b.jobs.size ? a : b), null);
    if (w && (!w.jobs.size || this.list.length >= this.max)) return w.jobs.size < Unpackers.EACH ? w : null;
    const made = { port: this.start(), jobs: new Map(), ticks: 0 };
    made.port.onmessage = ({ data: { id, values, error } }) => { const j = made.jobs.get(id); made.jobs.delete(id); made.ticks = 0; if (j) error === undefined ? j.resolve(values) : j.reject(new Error(error)); this._feed(); };
    made.port.onerror = (e) => { if (e.preventDefault) e.preventDefault(); this._stop(new Error(`the worker that unpacks images stopped (${(e && e.message) || 'it could not start'})`)); };
    made.port.onmessageerror = () => this._stop(new Error('the answer of the worker that unpacks images could not be read'));
    this.list.push(made); return made;
  }
  // A worker with work that says nothing for `quiet` ms has ended without a word, or its script never came. Counted in four ticks, not by the
  // clock: after the page itself stood still, or the computer slept, the answers that wait are read before the next tick.
  _watch() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      const busy = this.list.filter((w) => w.jobs.size);
      if (!busy.length) { clearInterval(this.timer); this.timer = 0; } else if (busy.some((w) => ++w.ticks > 4)) this._stop(new Error('the worker that unpacks images does not answer'));
    }, this.quiet / 4);
  }
  _stop(err) {   // from now on the page does it; what a worker had is read again (Zarr._load tries again), what waits here is done here
    const first = !this.off; this.off = true; clearInterval(this.timer); this.timer = 0; const all = this.list; this.list = [];
    for (const w of all) { w.port.terminate(); for (const j of w.jobs.values()) j.reject(err); w.jobs.clear(); }
    if (first) this.onstop(err); this._page();
  }
  async _page() {   // one after the other, and the page can answer between two
    if (this.paging) return; this.paging = true;
    for (let j; (j = this.queue.shift());) {
      try { j.resolve(unpackChunk(j.buf, j.n, j.part)); } catch (e) { j.reject(e); }
      this.onroom(); if (this.queue.length) await new Promise((r) => setTimeout(r, 0));
    }
    this.paging = false;
  }
}

const cores = (globalThis.navigator && navigator.hardwareConcurrency) || 2;
export const UNPACK = new Unpackers(typeof Worker === 'function' ? Math.max(1, Math.min(4, cores >> 1)) : 0, () => new Worker(new URL('./unpack-worker.js', import.meta.url), { type: 'module' }));
