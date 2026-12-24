// Unpacking the chunks of a zarr (Blosc with Zstandard) in workers, so that the page answers while a slab opens (issue #329).
// Where no worker can start (Node, a strict page), the page unpacks them itself: the values are the same.
import { bloscDecode } from './blosc.js';
import * as fz from './vendor/fzstd.js';   // fzstd 0.1.1 from npm, bundled by scripts/build.mjs (no CDN: issue #70)

/** the `n` 16-bit values of a packed chunk */
export function unpackChunk(buf, n) {
  const raw = bloscDecode(buf, (s, o) => fz.decompress(s, o)), a = new Uint16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1);
  if (a.length !== n) throw new Error(`chunk has ${a.length} values, expected ${n}`);
  return a;
}

/** A few workers that share the work. `start` makes one; `max` is how many there can be. They start with the first chunk. */
export class Unpackers {
  constructor(max, start) { this.max = max; this.start = start; this.list = []; this.serial = 0; this.off = !max; }
  /** the values of a packed chunk; `buf` goes to the worker and cannot be used afterwards */
  async unpack(buf, n) {
    if (this.off) return unpackChunk(buf, n);
    let w;
    try { w = this._pick(); } catch (e) { this._stop(e); return unpackChunk(buf, n); }
    return new Promise((resolve, reject) => {
      const id = ++this.serial; w.jobs.set(id, { resolve, reject });
      w.port.postMessage({ id, buf, n }, [buf.buffer]);
    });
  }
  _pick() {   // an idle worker, or a new one while there can be more, or the one with the least to do
    const w = this.list.reduce((a, b) => (a && a.jobs.size <= b.jobs.size ? a : b), null);
    if (w && (!w.jobs.size || this.list.length >= this.max)) return w;
    const made = { port: this.start(), jobs: new Map() };
    made.port.onmessage = ({ data: { id, values, error } }) => { const j = made.jobs.get(id); made.jobs.delete(id); if (j) error === undefined ? j.resolve(values) : j.reject(new Error(error)); };
    made.port.onerror = (e) => { if (e.preventDefault) e.preventDefault(); this._stop(new Error(`the worker that unpacks images stopped (${(e && e.message) || 'it could not start'})`)); };
    this.list.push(made); return made;
  }
  _stop(err) {   // from now on the page does it; what a worker had is read again (Zarr._load tries again)
    this.off = true; const all = this.list; this.list = [];
    for (const w of all) { w.port.terminate(); for (const j of w.jobs.values()) j.reject(err); w.jobs.clear(); }
  }
}

const cores = (globalThis.navigator && navigator.hardwareConcurrency) || 2;
export const UNPACK = new Unpackers(typeof Worker === 'function' ? Math.max(1, Math.min(4, cores >> 1)) : 0, () => new Worker(new URL('./unpack-worker.js', import.meta.url), { type: 'module' }));
