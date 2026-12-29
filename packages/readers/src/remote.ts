// A file of the DANDI archive read by range requests, with the parts of Blob the readers use. Blocks of 1 MB are kept while the file is
// open, and neighboring blocks are asked for together. Only the archive's own storage is read (the page's policy says the same).
import { STALLED, timeLimit } from '@allineate/core';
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
  /** of the requests that run. Any byte of this file starts them again: a large request, and one that waits behind others, may take longer */
  private readonly limits = new Set<ReturnType<typeof timeLimit>>();
  constructor(
    ref: RemoteRef,
    private readonly get: typeof fetch = (...a) => fetch(...a),
    private readonly wait: readonly number[] = WAIT,
    private readonly stalled = STALLED,
    /** `stop` ends the reading; `part` hears how much of a file has come that is read in one request (0 to 1) */
    private readonly more: { stop?: AbortSignal; part?: (part: number) => void } = {},
  ) {
    if (!DANDI_BLOB.test(ref.url)) throw new ReadError(`${ref.name}: only files of the DANDI archive are read`);
    if (!Number.isSafeInteger(ref.size) || ref.size <= 0) throw new ReadError(`${ref.name}: the size of the file is not known`);
    ({ name: this.name, size: this.size, url: this.url } = ref);
  }
  /** the bytes of an answer when there are `length` of them, else what is wrong. It is not read further when more come */
  private async bytes(r: Response, from: number, length: number): Promise<Uint8Array | string> {
    const b = new Uint8Array(length);
    let n = 0;
    const body = r.body?.getReader();
    while (body) {
      const { done, value } = await body.read();
      if (done) break;
      for (const l of this.limits) l.again();
      if (n + value.length > length) {
        await body.cancel().catch(() => {});
        return `more than the ${length} bytes asked for`;
      }
      b.set(value, n);
      n += value.length;
      this.more.part?.((from + n) / this.size);
    }
    return n === length ? b : `${n} bytes instead of ${length}`;
  }
  private async request(from: number, to: number): Promise<Uint8Array> {
    for (let t = 0; ; t++) {
      let why: string;
      const limit = timeLimit(this.more.stop, this.stalled);
      this.limits.add(limit);
      try {
        const r = await this.get(this.url, { headers: { Range: `bytes=${from}-${to - 1}` }, signal: limit.signal });
        if (r.status === 206 || (r.status === 200 && from === 0 && to === this.size)) {
          const b = await this.bytes(r, from, to - from);
          if (typeof b !== 'string') return b;
          why = b;
        } else {
          if (r.status === 404 || r.status === 200)
            throw new ReadError(
              `${this.name}: ${r.status === 404 ? 'the archive does not hold this file' : 'the archive did not send a part of the file'}`,
            );
          why = `HTTP ${r.status}`;
        }
      } catch (e) {
        if (e instanceof ReadError || this.more.stop?.aborted) throw e;
        why = (e as Error).message;
      } finally {
        limit.done();
        this.limits.delete(limit);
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

/**
 * A file of the archive, read whole: who opens it then asks the archive for nothing more. `sha256`: its checksum in the archive, when it is
 * known. A browser shows a damaged picture without a word.
 */
export async function wholeFile(
  ref: RemoteRef,
  more: { stop?: AbortSignal; part?: (part: number) => void; sha256?: string } = {},
): Promise<File> {
  const b = await new RemoteFile(ref, undefined, undefined, undefined, more).arrayBuffer();
  if (more.sha256) {
    const sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map((v) => v.toString(16).padStart(2, '0')).join('');
    if (sum !== more.sha256) throw new ReadError(`${ref.name} is damaged: it is not the file that the archive lists`);
  }
  more.stop?.throwIfAborted(); // given up at the last moment
  return new File([b], ref.name);
}
