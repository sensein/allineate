// PNG: 1 to 16 bit, gray, color and palette, interlaced or not. Only the image itself is unpacked, and never more than its pixels need;
// color profiles and texts are skipped without being read.
import { inflateUpTo } from './blocks.js';
import { ReadError, type Plane } from './types.js';

const SAMPLES: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const COLOR: Record<number, string> = { 0: 'gray', 2: 'color', 3: 'palette', 4: 'gray and transparency', 6: 'color and transparency' };
/** refuses what the PNG standard does not know, saying what it is */
export function checkPngKind(b: Uint8Array, name: string): void {
  const [depth, type, packing, filter, interlace] = [b[24]!, b[25]!, b[26]!, b[27]!, b[28]!];
  const no = (what: string): never => {
    throw new ReadError(`${name}: a PNG with ${what} is not read`);
  };
  if (!DEPTHS[type]) no(`color type ${type}`);
  if (!DEPTHS[type]!.includes(depth)) no(`${depth} bits per sample and ${COLOR[type]}`);
  if (packing) no(`compression method ${packing}`);
  if (filter) no(`filter method ${filter}`);
  if (interlace > 1) no(`interlace method ${interlace}`);
}
export async function decodePng(b: Uint8Array, name: string, channels: 1 | 3): Promise<Plane> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const [width, height, depth, type, interlaced] = [v.getUint32(16), v.getUint32(20), b[24]!, b[25]!, b[28]!];
  checkPngKind(b, name);
  const spp = SAMPLES[type]!;
  let palette: Uint8Array | null = null;
  const parts: Uint8Array[] = [];
  let total = 0;
  for (let i = 33; i + 8 <= b.length;) {
    const n = v.getUint32(i);
    const t = v.getUint32(i + 4);
    const d = b.subarray(i + 8, Math.min(b.length, i + 8 + n));
    if (t === 0x49444154) {
      parts.push(d);
      total += d.length;
    } else if (t === 0x504c5445) palette = d;
    else if (t === 0x49454e44) break;
    i += n + 12;
  }
  if (type === 3 && !palette) throw new ReadError(`${name} has no color table`);
  const bpp = Math.max(1, (spp * depth) / 8);
  const rowBytes = (w: number) => Math.ceil((w * spp * depth) / 8);
  const passes = interlaced
    ? [
        [0, 0, 8, 8],
        [4, 0, 8, 8],
        [0, 4, 4, 8],
        [2, 0, 4, 4],
        [0, 2, 2, 4],
        [1, 0, 2, 2],
        [0, 1, 1, 2],
      ]
    : [[0, 0, 1, 1]];
  const dims = passes.map(([x0, y0, dx, dy]) => [Math.ceil((width - x0!) / dx!), Math.ceil((height - y0!) / dy!)] as const);
  const need = dims.reduce((s, [w, h]) => s + (w > 0 && h > 0 ? h * (1 + rowBytes(w)) : 0), 0);
  const packed = new Uint8Array(total);
  parts.reduce((at, p) => (packed.set(p, at), at + p.length), 0);
  const raw = await inflateUpTo(packed, need);
  if (raw.length < need) throw new ReadError(`${name} is cut short: it has ${Math.floor((100 * raw.length) / need)}% of its pixels`);
  const n = width * height;
  const out = depth === 16 ? new Uint16Array(n * channels) : new Uint8Array(n * channels);
  let at = 0;
  passes.forEach(([x0, y0, dx, dy], k) => {
    const [w, h] = dims[k]!;
    if (w <= 0 || h <= 0) return;
    const rb = rowBytes(w);
    let prev: Uint8Array = new Uint8Array(rb);
    for (let y = 0; y < h; y++) {
      const filter = raw[at]!;
      const r = raw.subarray(at + 1, at + 1 + rb);
      at += 1 + rb;
      if (filter > 4) throw new ReadError(`${name} is damaged`);
      for (let i = 0; i < rb; i++) {
        const a = i >= bpp ? r[i - bpp]! : 0;
        const u = prev[i]!;
        const c = i >= bpp ? prev[i - bpp]! : 0;
        let add = 0;
        if (filter === 1) add = a;
        else if (filter === 2) add = u;
        else if (filter === 3) add = (a + u) >> 1;
        else if (filter === 4) {
          const p = a + u - c;
          const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - u), Math.abs(p - c)];
          add = pa <= pb && pa <= pc ? a : pb <= pc ? u : c;
        }
        r[i] = r[i]! + add;
      }
      prev = r;
      let o = (y0! + y * dy!) * width + x0!;
      for (let x = 0; x < w; x++, o += dx!) {
        const s = x * spp;
        const sample = (q: number): number => {
          if (depth === 8) return r[q]!;
          if (depth === 16) return (r[2 * q]! << 8) | r[2 * q + 1]!;
          return (r[(q * depth) >> 3]! >> (8 - depth - ((q * depth) & 7))) & ((1 << depth) - 1);
        };
        if (type === 3) {
          const e = 3 * sample(s);
          for (let q = 0; q < 3; q++) out[q * n + o] = palette![e + q] ?? 0;
        } else for (let q = 0; q < channels; q++) out[q * n + o] = sample(s + q);
      }
    }
  });
  return { width, height, data: out };
}
