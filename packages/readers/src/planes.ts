// PNG and JPEG images: one file is one plane; several files are a series of planes (the caller has sorted them).
import type { DataType, Orientation } from '@hwseg/core';
import { checkPngKind, decodePng } from './png.js';
import {
  asOrientation,
  checkSize,
  hintFromUm,
  READ_LIMITS,
  turned,
  ReadError,
  type Readable,
  type OpenFiles,
  type Plane,
  type SizeHint,
} from './types.js';

interface Head {
  width: number;
  height: number;
  /** channels shown: 1, or 3 (RGB) */
  channels: 1 | 3;
  dtype: DataType;
  hint?: SizeHint;
  note?: string;
  orientation: Orientation;
}
const bytes = async (f: Readable, n = f.size) => {
  if (n === f.size && n > READ_LIMITS.wholeFileBytes)
    throw new ReadError(
      `${f.name} has ${Math.round(f.size / 1e6)} MB: PNG and JPEG files are read up to ${READ_LIMITS.wholeFileBytes / 1e6} MB`,
    );
  return new Uint8Array(await f.slice(0, n).arrayBuffer());
};

/** IHDR, pHYs of a PNG */
export function pngHead(b: Uint8Array, name: string): Head {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 33 || v.getUint32(12) !== 0x49484452) throw new ReadError(`${name} is not a complete PNG`);
  const type = b[25]!;
  const depth = b[24]!;
  checkPngKind(b, name);
  let hint: SizeHint | undefined;
  let clear = type === 4 || type === 6;
  let moving = false;
  for (let i = 8; i + 12 <= b.length;) {
    const n = v.getUint32(i);
    const t = v.getUint32(i + 4);
    if (t === 0x49444154) break; // IDAT
    if (t === 0x74524e53) clear = true; // tRNS
    if (t === 0x6163544c) moving = true; // acTL
    if (t === 0x70485973 && i + 21 <= b.length && b[i + 16] === 1)
      hint = hintFromUm(1e6 / v.getUint32(i + 8), 'from the resolution in the PNG file, which may be meant for printing');
    i += n + 12;
  }
  const notes = [
    clear ? 'The transparency of the image is left out.' : '',
    moving ? 'The file is an animation: only its first picture is shown.' : '',
    depth < 8 && type === 0 ? `The image has ${depth} bit per pixel: values 0 to ${2 ** depth - 1}.` : '',
  ].filter(Boolean);
  return {
    width: v.getUint32(16),
    height: v.getUint32(20),
    channels: type === 0 || type === 4 ? 1 : 3,
    dtype: depth === 16 ? 'uint16' : 'uint8',
    orientation: 1,
    ...(hint ? { hint } : {}),
    ...(notes.length ? { note: notes.join(' ') } : {}),
  };
}
/** the frame header of a JPEG, and whether its EXIF data asks to turn it */
export function jpegHead(b: Uint8Array, name: string): Head {
  let orientation: Orientation = 1;
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) break;
    const m = b[i + 1]!;
    const n = (b[i + 2]! << 8) | b[i + 3]!;
    if (m === 0xff) {
      i++;
      continue;
    }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      const comps = b[i + 9]!;
      if (b[i + 4] !== 8 || (m !== 0xc0 && m !== 0xc1 && m !== 0xc2))
        throw new ReadError(`${name}: this kind of JPEG (12 bit, lossless or arithmetic) is not read`);
      if (comps !== 1 && comps !== 3)
        throw new ReadError(`${name}: a JPEG with ${comps} color components (CMYK) is not read; save it as RGB`);
      const w = (b[i + 7]! << 8) | b[i + 8]!;
      const h = (b[i + 5]! << 8) | b[i + 6]!;
      if (w * h > READ_LIMITS.jpegPixels)
        throw new ReadError(`${name} has ${w} x ${h} pixels: a JPEG is read up to ${READ_LIMITS.jpegPixels / 1e6} million pixels`);
      const [width, height] = orientation >= 5 ? [h, w] : [w, h]; // as shown
      return { width, height, channels: comps, dtype: 'uint8', orientation };
    }
    if (m === 0xe1) orientation = exifOrientation(b.subarray(i + 4, i + 2 + n)) ?? orientation;
    i += 2 + n;
  }
  throw new ReadError(`${name} is not a JPEG this page can read`);
}
function exifOrientation(a: Uint8Array): Orientation | null {
  if (String.fromCharCode(...a.subarray(0, 4)) !== 'Exif' || a.length < 20) return null;
  const v = new DataView(a.buffer, a.byteOffset + 6, a.byteLength - 6);
  const le = v.getUint16(0) === 0x4949;
  const at = v.getUint32(4, le);
  if (at + 2 > v.byteLength) return null;
  for (let k = 0, n = v.getUint16(at, le); k < n && at + 14 + 12 * k <= v.byteLength; k++)
    if (v.getUint16(at + 2 + 12 * k, le) === 0x112) return asOrientation(v.getUint16(at + 10 + 12 * k, le));
  return null;
}

const pngPlane = async (f: Readable, h: Head): Promise<Plane> => decodePng(await bytes(f), f.name, h.channels);
async function jpegPlane(f: Readable, h: Head): Promise<Plane> {
  const data = await bytes(f);
  let scans = 0;
  for (let i = data.indexOf(0xff); i >= 0; i = data.indexOf(0xff, i + 1)) if (data[i + 1] === 0xda) scans++;
  if (scans > READ_LIMITS.jpegScans) throw new ReadError(`${f.name} has ${scans} scans: the file is damaged`);
  const m = await import('jpeg-js');
  const decode = m.decode ?? (m as unknown as { default: typeof m }).default.decode;
  const mp = READ_LIMITS.jpegPixels / 1e6;
  let p: { width: number; height: number; data: Uint8Array };
  try {
    p = decode(data, { useTArray: true, formatAsRGBA: false, maxResolutionInMP: mp, maxMemoryUsageInMB: 3000 });
  } catch (e) {
    throw new ReadError(`${f.name} could not be decoded: it is damaged or an unusual JPEG (${(e as Error).message})`);
  }
  const stored = h.orientation >= 5 ? [h.height, h.width] : [h.width, h.height];
  if (p.width !== stored[0] || p.height !== stored[1]) throw new ReadError(`${f.name} is damaged: its parts give different sizes`);
  const n = p.width * p.height;
  const out = new Uint8Array(n * h.channels);
  for (let c = 0; c < h.channels; c++) for (let i = 0, o = c * n; i < n; i++, o++) out[o] = p.data[i * 3 + c]!;
  return turned({ width: p.width, height: p.height, data: out }, h.orientation, h.channels);
}

export const UNEVEN = 'The planes have different sizes: each stands at the upper left, with 0 around it.';
type Kind = { channels: number; dtype: DataType };
export const differ = (an: string, a: Kind, bn: string, b: Kind): string =>
  `the planes differ: ${an} has ${a.channels} channel${a.channels > 1 ? 's' : ''} of ${a.dtype}, ${bn} has ${b.channels} of ${b.dtype}`;

const opener =
  (
    format: string,
    head: (b: Uint8Array, name: string) => Head,
    headBytes: number,
    plane: (f: Readable, h: Head) => Promise<Plane>,
  ): OpenFiles =>
  async (files) => {
    const heads: Head[] = [];
    for (const f of files) {
      const h = head(await bytes(f, Math.min(headBytes, f.size)), f.name);
      const a = heads[0];
      if (a && (a.channels !== h.channels || a.dtype !== h.dtype)) throw new ReadError(differ(files[0]!.name, a, f.name, h));
      heads.push(h);
    }
    const h = heads[0]!;
    const [height, width] = [Math.max(...heads.map((q) => q.height)), Math.max(...heads.map((q) => q.width))];
    checkSize(width, height, files.length, h.channels, h.dtype);
    const uneven = heads.some((q) => q.width !== width || q.height !== height);
    return {
      info: {
        format: files.length > 1 ? `${format} series` : format,
        shape: files.length > 1 ? 'sections' : 'plane',
        ...(files.length > 1 ? { shapeUnknown: true } : {}),
        dtype: h.dtype,
        channels: h.channels === 3 ? ['red', 'green', 'blue'].map((name) => ({ name })) : [{ name: 'image' }],
        rgb: h.channels === 3,
        size: [files.length, height, width],
        voxel: [null, null, null],
        notes: [
          ...new Set(heads.map((q) => q.note).filter((q): q is string => !!q)),
          ...(uneven ? [UNEVEN] : []),
          ...(heads.some((q) => q.orientation > 1)
            ? ['Turned as the camera noted in the file; all coordinates are those of the turned image.']
            : []),
        ],
        ...(files.length > 1 || h.orientation > 1
          ? {
              planes: files.map((f, i) => {
                const q = heads[i]!;
                return {
                  name: f.name,
                  ...(q.orientation > 1 ? { orientation: q.orientation } : {}),
                  ...(uneven ? { size: [q.height, q.width] as [number, number] } : {}),
                };
              }),
            }
          : {}),
        ...(h.hint ? { hint: h.hint } : {}),
      },
      plane: (z) => plane(files[z]!, heads[z]!),
    };
  };
export const openPng = opener('PNG', pngHead, 1 << 16, pngPlane);
export const openJpeg = opener('JPEG', jpegHead, 1 << 20, jpegPlane);
