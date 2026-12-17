// A minimal ZIP container for the project file (issue #22): a store-only writer and a validating reader. Pure: no DOM, no
// network; decompression goes through the platform's DecompressionStream (browsers and node >= 21.2), injected for tests.
//
// Why not a library: the payload is already compressed (label chunks are zlib streams, JSON is small), so the writer only
// stores; the reader's real job is refusing hostile files (path traversal, zip bombs, overlapping entries, encryption,
// zip64, wrong CRCs), which a general-purpose library leaves to its caller anyway; and the page loads no third-party code
// for it (security review #26, M4). Entries made by other tools may be stored or deflated (method 0 or 8).

export class ZipError extends Error {
  override name = 'ZipError';
}

export interface ZipEntryIn {
  name: string;
  data: Uint8Array;
}

/** Limits a reader enforces before and while decompressing. */
export interface ZipLimits {
  /** most entries in the archive */
  maxEntries: number;
  /** most uncompressed bytes of one entry */
  maxEntryBytes: number;
  /** most uncompressed bytes of all entries together */
  maxTotalBytes: number;
  /** highest uncompressed / compressed ratio of a deflated entry */
  maxRatio: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = { maxEntries: 50000, maxEntryBytes: 256 << 20, maxTotalBytes: 1 << 30, maxRatio: 1000 };

/** Decompress `data` in `format`, failing as soon as the output exceeds `maxOut` bytes. */
export type Inflate = (format: 'deflate' | 'deflate-raw', data: Uint8Array, maxOut: number) => Promise<Uint8Array>;

// ---- CRC-32 (IEEE 802.3, the one ZIP uses)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Names the writer and reader accept: relative paths of [A-Za-z0-9._-] segments separated by '/', no '.' or '..' segment. */
export function safeEntryName(name: string): boolean {
  if (!name || name.length > 255 || name.startsWith('/') || name.endsWith('/')) return false;
  return name.split('/').every((s) => /^[A-Za-z0-9._-]+$/.test(s) && s !== '.' && s !== '..');
}

/** MS-DOS date and time of a ZIP header (local time fields written from UTC, 2-second resolution, 1980-2107). */
function dosTime(d: Date): { time: number; date: number } {
  const y = Math.min(2107, Math.max(1980, d.getUTCFullYear()));
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((y - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const UTF8_FLAG = 0x0800;

/**
 * A ZIP archive holding `entries` uncompressed (method 0), in the given order. Names must pass `safeEntryName` and be unique.
 * `mtime` is written as every entry's modification time (fixed, so the same input gives the same bytes).
 */
export function writeZip(entries: readonly ZipEntryIn[], mtime: Date = new Date(Date.UTC(1980, 0, 1))): Uint8Array {
  if (entries.length > 0xffff) throw new ZipError(`too many entries (${entries.length}) for a ZIP without zip64`);
  const enc = new TextEncoder();
  const seen = new Set<string>();
  const { time, date } = dosTime(mtime);
  const recs = entries.map((e) => {
    if (!safeEntryName(e.name)) throw new ZipError(`invalid entry name ${JSON.stringify(e.name)}`);
    if (seen.has(e.name)) throw new ZipError(`duplicate entry ${e.name}`);
    seen.add(e.name);
    return { name: enc.encode(e.name), data: e.data, crc: crc32(e.data), offset: 0 };
  });
  let size = 22;
  for (const r of recs) size += 30 + r.name.length + r.data.length + 46 + r.name.length;
  if (size > 0xffffffff) throw new ZipError('archive larger than 4 GiB (zip64 is not written)');
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  let o = 0;
  const u16 = (v: number) => {
    dv.setUint16(o, v, true);
    o += 2;
  };
  const u32 = (v: number) => {
    dv.setUint32(o, v >>> 0, true);
    o += 4;
  };
  for (const r of recs) {
    r.offset = o;
    u32(LOCAL);
    u16(10); // version needed: 1.0 (stored)
    u16(UTF8_FLAG);
    u16(0); // method: stored
    u16(time);
    u16(date);
    u32(r.crc);
    u32(r.data.length);
    u32(r.data.length);
    u16(r.name.length);
    u16(0);
    out.set(r.name, o);
    o += r.name.length;
    out.set(r.data, o);
    o += r.data.length;
  }
  const cdStart = o;
  for (const r of recs) {
    u32(CENTRAL);
    u16(0x0314); // made by: unix, spec 2.0
    u16(10);
    u16(UTF8_FLAG);
    u16(0);
    u16(time);
    u16(date);
    u32(r.crc);
    u32(r.data.length);
    u32(r.data.length);
    u16(r.name.length);
    u16(0); // extra
    u16(0); // comment
    u16(0); // disk
    u16(0); // internal attributes
    u32(0o100644 << 16); // external attributes: a regular file, rw-r--r--
    u32(r.offset);
    out.set(r.name, o);
    o += r.name.length;
  }
  const cdSize = o - cdStart;
  u32(END);
  u16(0);
  u16(0);
  u16(recs.length);
  u16(recs.length);
  u32(cdSize);
  u32(cdStart);
  u16(0);
  return out;
}

/** Decompression through the platform's DecompressionStream, stopped as soon as the output exceeds `maxOut` bytes. */
export const streamInflate: Inflate = async (format, data, maxOut) => {
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  writer.write(data as Uint8Array<ArrayBuffer>).catch(() => {});
  writer.close().catch(() => {});
  const reader = ds.readable.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > maxOut) {
        await reader.cancel().catch(() => {});
        throw new ZipError(`decompressed data exceeds ${maxOut} bytes`);
      }
      parts.push(value);
    }
  } catch (e) {
    if (e instanceof ZipError) throw e;
    throw new ZipError(`corrupt ${format} data: ${(e as Error).message || e}`);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/** Central-directory record of one entry. */
export interface ZipEntryInfo {
  name: string;
  method: 0 | 8;
  compressedSize: number;
  size: number;
  crc: number;
  offset: number;
}

/** Parse and check the central directory: names, sizes and limits, without reading entry data. */
export function listZip(bytes: Uint8Array, limits: ZipLimits = DEFAULT_ZIP_LIMITS): ZipEntryInfo[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = bytes.length;
  if (n < 22) throw new ZipError('not a ZIP file (too short)');
  let end = -1;
  for (let i = n - 22; i >= Math.max(0, n - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === END && i + 22 + dv.getUint16(i + 20, true) === n) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ZipError('not a ZIP file (no end of central directory)');
  const disk = dv.getUint16(end + 4, true);
  const cdDisk = dv.getUint16(end + 6, true);
  const count = dv.getUint16(end + 8, true);
  const total = dv.getUint16(end + 10, true);
  const cdSize = dv.getUint32(end + 12, true);
  const cdOff = dv.getUint32(end + 16, true);
  if (disk !== 0 || cdDisk !== 0 || count !== total) throw new ZipError('multi-disk ZIP files are not supported');
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) throw new ZipError('zip64 files are not supported');
  if (cdOff + cdSize > end) throw new ZipError('central directory outside the file');
  if (count > limits.maxEntries) throw new ZipError(`${count} entries (limit ${limits.maxEntries})`);
  const dec = new TextDecoder('utf-8', { fatal: true });
  const out: ZipEntryInfo[] = [];
  const names = new Set<string>();
  let p = cdOff;
  let sum = 0;
  for (let k = 0; k < count; k++) {
    if (p + 46 > cdOff + cdSize || dv.getUint32(p, true) !== CENTRAL) throw new ZipError('corrupt central directory');
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true);
    const size = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true);
    const xlen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const offset = dv.getUint32(p + 42, true);
    if (p + 46 + nlen + xlen + clen > cdOff + cdSize) throw new ZipError('corrupt central directory');
    let name: string;
    try {
      name = dec.decode(bytes.subarray(p + 46, p + 46 + nlen));
    } catch {
      throw new ZipError('an entry name is not UTF-8');
    }
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/') && size === 0) continue; // directory records (written by zip tools) carry nothing
    if (!safeEntryName(name)) throw new ZipError(`unsafe entry name ${JSON.stringify(name.slice(0, 80))}`);
    if (names.has(name)) throw new ZipError(`duplicate entry ${name}`);
    names.add(name);
    if (flags & 0x41) throw new ZipError(`${name}: encrypted entries are not supported`);
    if (method !== 0 && method !== 8) throw new ZipError(`${name}: compression method ${method} is not supported (stored or deflate only)`);
    if (csize === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) throw new ZipError('zip64 files are not supported');
    if (method === 0 && csize !== size) throw new ZipError(`${name}: stored entry with different sizes`);
    if (size > limits.maxEntryBytes) throw new ZipError(`${name}: ${size} bytes (limit ${limits.maxEntryBytes})`);
    if (method === 8 && size > Math.max(1, csize) * limits.maxRatio)
      throw new ZipError(`${name}: compression ratio above ${limits.maxRatio}`);
    sum += size;
    if (sum > limits.maxTotalBytes) throw new ZipError(`more than ${limits.maxTotalBytes} uncompressed bytes in total`);
    out.push({ name, method: method as 0 | 8, compressedSize: csize, size, crc, offset });
  }
  // entries must not overlap one another or the central directory (overlapping entries are a known zip-bomb construction)
  const spans = out.map((e) => {
    if (e.offset + 30 > cdOff || dv.getUint32(e.offset, true) !== LOCAL) throw new ZipError(`${e.name}: missing local header`);
    const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
    return { e, start, end: start + e.compressedSize };
  });
  spans.sort((a, b) => a.e.offset - b.e.offset);
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i]!;
    const next = i + 1 < spans.length ? spans[i + 1]!.e.offset : cdOff;
    if (s.end > next) throw new ZipError(`${s.e.name}: data overlaps the next entry`);
  }
  return out;
}

/** Read every entry: checks names, limits, overlap and CRCs. Returns entry name -> bytes (in archive order). */
export async function readZip(
  bytes: Uint8Array,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
  inflate: Inflate = streamInflate,
): Promise<Map<string, Uint8Array>> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map<string, Uint8Array>();
  for (const e of listZip(bytes, limits)) {
    const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
    const raw = bytes.subarray(start, start + e.compressedSize);
    const data = e.method === 0 ? raw : await inflate('deflate-raw', raw, e.size);
    if (data.length !== e.size) throw new ZipError(`${e.name}: ${data.length} bytes, the directory says ${e.size}`);
    if (crc32(data) !== e.crc) throw new ZipError(`${e.name}: CRC mismatch (corrupt file)`);
    out.set(e.name, data);
  }
  return out;
}
