// A file of the DANDI archive read by range requests, with the parts of Blob the readers use. Blocks of 1 MB are kept while the file is
// open, and neighboring blocks are asked for together. Only the archive's own storage is read (the page's policy says the same).
import { STALLED } from '@hwseg/core';
import { ReadError, type Readable, type RemoteRef } from './types.js';

const BLOCK = 1 << 20;
const KEEP = 256; // blocks
export const DANDI_BLOB =
  /^https:\/\/dandiarchive\.s3\.amazonaws\.com\/blobs\/[0-9a-f]{3}\/[0-9a-f]{3}\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const WAIT = [300, 1000, 3000]; // ms before a failed request is tried again

/** The file with its size: the storage is asked when the archive does not state it. */
export async function withSize(ref: RemoteRef, get: typeof fetch = (...a) => fetch(...a)): Promise<RemoteRef> {
  if (ref.size > 0 || !DANDI_BLOB.test(ref.url)) return ref;
  const r = await get(ref.url, { method: 'HEAD' }).catch(() => null);
  if (r?.status === 404) throw new ReadError(`${ref.name}: the archive does not hold this file`);
  return { ...ref, size: r?.ok ? Number(r.headers.get('content-length')) : 0 };
}

export class RemoteFile implements Readable {
  readonly name: string;
  readonly size: number;
  private readonly url: string;
  private readonly blocks = new Map<number, Promise<Uint8Array>>();
  /** when the last bytes came: a large request, and one that waits for a connection behind others of this file, may take longer */
  private heard = 0;
  constructor(
    ref: RemoteRef,
    private readonly get: typeof fetch = (...a) => fetch(...a),
    private readonly wait: readonly number[] = WAIT,
    private readonly stalled = STALLED,
  ) {
    if (!DANDI_BLOB.test(ref.url)) throw new ReadError(`${ref.name}: only files of the DANDI archive are read`);
    if (!Number.isSafeInteger(ref.size) || ref.size <= 0) throw new ReadError(`${ref.name}: the size of the file is not known`);
    ({ name: this.name, size: this.size, url: this.url } = ref);
  }
  /** the bytes of an answer, `length` of them; it ends early when more come */
  private async bytes(r: Response, length: number): Promise<{ b: Uint8Array; n: number }> {
    const b = new Uint8Array(length);
    let n = 0;
    const body = r.body!.getReader();
    for (;;) {
      const { done, value } = await body.read();
      if (done) return { b, n };
      this.heard = Date.now();
      if (n + value.length <= length) b.set(value, n);
      n += value.length;
    }
  }
  private async request(from: number, to: number): Promise<Uint8Array> {
    for (let t = 0; ; t++) {
      let why: string;
      const give = new AbortController();
      const start = Date.now();
      const watch = setInterval(() => {
        if (Date.now() - Math.max(start, this.heard) > this.stalled) give.abort(new Error('no answer'));
      }, this.stalled / 12);
      try {
        const r = await this.get(this.url, { headers: { Range: `bytes=${from}-${to - 1}` }, signal: give.signal });
        if (r.status === 206 || (r.status === 200 && from === 0 && to === this.size)) {
          const { b, n } = await this.bytes(r, to - from);
          if (n === to - from) return b;
          why = `${n} bytes instead of ${to - from}`;
        } else {
          if (r.status === 404 || r.status === 200)
            throw new ReadError(
              `${this.name}: ${r.status === 404 ? 'the archive does not hold this file' : 'the archive did not send a part of the file'}`,
            );
          why = `HTTP ${r.status}`;
        }
      } catch (e) {
        if (e instanceof ReadError) throw e;
        why = (e as Error).message;
      } finally {
        clearInterval(watch);
      }
      if (t >= this.wait.length) throw Object.assign(new Error(`${this.name} could not be read (${why})`), { transient: true });
      await new Promise((r) => setTimeout(r, this.wait[t]));
    }
  }
  private async range(from: number, to: number): Promise<ArrayBuffer> {
    const a = Math.max(0, from);
    const b = Math.min(this.size, to);
    if (b <= a) return new ArrayBuffer(0);
    const i0 = Math.floor(a / BLOCK);
    const i1 = Math.floor((b - 1) / BLOCK);
    for (let i = i0; i <= i1; i++) {
      if (this.blocks.has(i)) continue;
      let j = i;
      while (j < i1 && !this.blocks.has(j + 1) && j - i < 31) j++;
      const start = i * BLOCK;
      const all = this.request(start, Math.min(this.size, (j + 1) * BLOCK));
      for (let k = i; k <= j; k++) {
        const p = all.then((d) => d.subarray(k * BLOCK - start, (k + 1) * BLOCK - start));
        p.catch(() => this.blocks.delete(k));
        this.blocks.set(k, p);
      }
      i = j;
    }
    const parts: Promise<Uint8Array>[] = [];
    for (let i = i0; i <= i1; i++) {
      const p = this.blocks.get(i)!;
      this.blocks.delete(i);
      this.blocks.set(i, p); // most recently used last
      parts.push(p);
    }
    for (const k of this.blocks.keys()) {
      if (this.blocks.size <= Math.max(KEEP, i1 - i0 + 1)) break;
      this.blocks.delete(k);
    }
    const out = new Uint8Array(b - a);
    (await Promise.all(parts)).forEach((d, n) => {
      const at = (i0 + n) * BLOCK;
      const lo = Math.max(a, at);
      const hi = Math.min(b, at + d.length);
      out.set(d.subarray(lo - at, hi - at), lo - a);
    });
    return out.buffer;
  }
  slice(from = 0, to = this.size): { arrayBuffer(): Promise<ArrayBuffer> } {
    return { arrayBuffer: () => this.range(from, to) };
  }
  arrayBuffer(): Promise<ArrayBuffer> {
    return this.range(0, this.size);
  }
}
