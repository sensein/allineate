// The strips and tiles of a TIFF, decoded with a limit: never more than the pixels of the block need, whatever the file says. geotiff
// decompresses LZW, PackBits and JPEG; Deflate and Zstandard are undone here in pieces, so that a small file cannot unfold into
// gigabytes. The predictor is undone here too, in the byte order of the file (geotiff takes every file for little-endian there).
import type { GeoTIFFImage } from 'geotiff';
import { jpegHead } from './planes.js';
import { READ_LIMITS, ReadError } from './types.js';

export interface BlockParameters {
  tileWidth: number;
  tileHeight: number;
  planarConfiguration?: number;
  bitsPerSample: number | ArrayLike<number>;
  predictor?: number;
  JPEGTables?: ArrayLike<number>;
}
const NAMES: Record<number, string> = {
  2: 'CCITT',
  3: 'CCITT fax',
  4: 'CCITT fax',
  6: 'old JPEG',
  34887: 'LERC',
  34925: 'LZMA',
  50001: 'WebP',
  50002: 'JPEG XL',
  33003: 'JPEG 2000',
  33005: 'JPEG 2000',
  34712: 'JPEG 2000',
};
const READ = new Set([1, 5, 7, 8, 32946, 32773, 50000, 34892]);

/** Pieces from a decompressor into one buffer of at most `limit` bytes; what comes after is not kept. */
class Collect {
  readonly out: Uint8Array;
  n = 0;
  constructor(readonly limit: number) {
    this.out = new Uint8Array(limit);
  }
  get full(): boolean {
    return this.n >= this.limit;
  }
  add(b: Uint8Array): void {
    const k = Math.min(b.length, this.limit - this.n);
    this.out.set(b.subarray(0, k), this.n);
    this.n += k;
  }
}
const PIECE = 1 << 14; // compressed bytes given to a decompressor at a time: it cannot run far past the limit
/** Undo zlib (or Zstandard) up to `limit` bytes. What follows the data is ignored, as other programs do. */
export async function inflateUpTo(data: Uint8Array, limit: number, kind: 'zlib' | 'zstd' = 'zlib'): Promise<Uint8Array> {
  const c = new Collect(limit);
  let ended = false;
  const add = (b: Uint8Array | null | undefined, last?: boolean) => {
    if (b) c.add(b);
    if (last) ended = true;
  };
  let push: (b: Uint8Array, last: boolean) => void;
  if (kind === 'zlib') {
    const { Unzlib } = await import('fflate');
    const u = new Unzlib(add);
    push = (b, last) => u.push(b, last);
  } else {
    const { Decompress } = await import('fzstd');
    const u = new Decompress(add);
    push = (b, last) => u.push(b, last);
  }
  // small pieces first: 1 KB of zeros packs a thousand times as much
  let step = 1 << 10;
  for (let i = 0; i < data.length && !c.full && !ended; i += step) {
    if (i) step = Math.min(PIECE, step * 2);
    const piece = data.subarray(i, i + step);
    try {
      push(piece, i + step >= data.length);
    } catch (e) {
      if (c.full) break;
      throw new ReadError(`the compressed data are cut short or damaged (${(e as Error).message})`);
    }
  }
  return c.out.subarray(0, c.n);
}

/** Undo the predictor of a block in place. `order`: true for little-endian. */
export function undoPredictor(block: Uint8Array, predictor: number, width: number, samples: number, bytes: number, order: boolean): void {
  const row = width * samples * bytes;
  const v = new DataView(block.buffer, block.byteOffset, block.byteLength);
  for (let at = 0; at + row <= block.length; at += row) {
    if (predictor === 3) {
      const r = block.subarray(at, at + row);
      for (let i = samples; i < row; i++) r[i] = r[i]! + r[i - samples]!;
      const c = r.slice();
      const n = width * samples;
      // the planes of bytes go from the most significant one down
      for (let i = 0; i < n; i++) for (let b = 0; b < bytes; b++) r[bytes * i + b] = c[(order ? bytes - 1 - b : b) * n + i]!;
    } else if (bytes === 1) for (let i = samples; i < row; i++) block[at + i] = block[at + i]! + block[at + i - samples]!;
    else if (bytes === 2)
      for (let i = samples * 2; i < row; i += 2)
        v.setUint16(at + i, v.getUint16(at + i, order) + v.getUint16(at + i - samples * 2, order), order);
    else if (bytes === 4)
      for (let i = samples * 4; i < row; i += 4)
        v.setUint32(at + i, v.getUint32(at + i, order) + v.getUint32(at + i - samples * 4, order), order);
    else
      for (let i = samples * 8; i < row; i += 8)
        v.setBigUint64(at + i, v.getBigUint64(at + i, order) + v.getBigUint64(at + i - samples * 8, order), order);
  }
}

export function checkCompression(c: number): void {
  if (!READ.has(c))
    throw new ReadError(`TIFF files with ${NAMES[c] ?? 'this'} compression (number ${c}) are not read; save it with LZW, Deflate or none`);
}

/** The decoder that geotiff takes in place of its pool of workers. */
export function blockDecoder(littleEndian: boolean) {
  return {
    bindParameters(compression: number, p: BlockParameters) {
      const bits = typeof p.bitsPerSample === 'number' ? [p.bitsPerSample] : Array.from(p.bitsPerSample ?? [1]);
      const samples = p.planarConfiguration === 2 ? 1 : bits.length;
      const expected = p.tileHeight * Math.ceil((p.tileWidth * samples * bits[0]!) / 8);
      return {
        decode: async (buffer: ArrayBuffer): Promise<ArrayBuffer> => {
          checkCompression(compression);
          if (expected > READ_LIMITS.planeBytes) throw new ReadError('a strip or tile of the TIFF is larger than an image this page reads');
          const data = new Uint8Array(buffer);
          if (compression === 1) return buffer;
          if (data.length > 2 * expected + (1 << 16))
            throw new ReadError('a strip or tile of the TIFF has more data than its pixels can need: the file is damaged');
          let out: Uint8Array;
          if (compression === 8 || compression === 32946) out = await inflateUpTo(data, expected);
          else if (compression === 50000 || compression === 34892) out = await inflateUpTo(data, expected, 'zstd');
          else {
            if (compression === 7) {
              const h = jpegHead(data, 'a part of the TIFF');
              if (h.width > 2 * p.tileWidth + 64 || h.height > 2 * p.tileHeight + 64)
                throw new ReadError('a JPEG part of the TIFF is larger than its place: the file is damaged');
            }
            const { getDecoder } = await import('geotiff');
            const d = await getDecoder(compression, { ...p, predictor: 1 } as never);
            out = new Uint8Array(
              (await (d as unknown as { decodeBlock(b: ArrayBuffer): Promise<ArrayBuffer> | ArrayBuffer }).decodeBlock(
                buffer,
              )) as ArrayBuffer,
            );
          }
          if (p.predictor && p.predictor !== 1) {
            if (bits.some((b) => b !== bits[0] || b % 8))
              throw new ReadError(`the TIFF uses a predictor with ${bits[0]} bits per pixel, which is not read`);
            if (p.predictor !== 2 && p.predictor !== 3) throw new ReadError(`the TIFF uses predictor ${p.predictor}, which is not read`);
            undoPredictor(out, p.predictor, p.tileWidth, samples, bits[0]! / 8, littleEndian);
          }
          return out.byteLength === out.buffer.byteLength ? (out.buffer as ArrayBuffer) : (out.slice().buffer as ArrayBuffer);
        },
      };
    },
  };
}
export type DecoderPool = NonNullable<NonNullable<Parameters<GeoTIFFImage['readRasters']>[0]>['pool']>;
