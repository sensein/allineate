// PNG and JPEG images: one file is one plane (several files: openSeries in image.ts).
import type { DataType, Orientation } from '@allineate/core';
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
/**
 * A JPEG without its color profile and its note about turning: a browser that shows an image follows them, and not every one can be told
 * not to. In one piece: Firefox does not unpack an image from a Blob of several parts.
 */
export function plainJpeg(b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(b.length);
  let n = 0;
  const add = (part: Uint8Array) => {
    out.set(part, n);
    n += part.length;
  };
  add(b.subarray(0, 2));
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff && b[i + 1] !== 0xda) {
    if (b[i + 1] === 0xff) {
      i++;
      continue;
    }
    const end = i + 2 + ((b[i + 2]! << 8) | b[i + 3]!);
    if (b[i + 1] !== 0xe1 && b[i + 1] !== 0xe2) add(b.subarray(i, end));
    i = end;
  }
  add(b.subarray(i));
  return out.subarray(0, n);
}
/**
 * Whether a canvas gives back what was painted on it. Some browsers give made-up values and no error, so that nobody is recognized by them:
 * Firefox with `privacy.resistFingerprinting`.
 */
function givesBack(on: OffscreenCanvasRenderingContext2D): boolean {
  const color = [18, 137, 214, 255];
  on.fillStyle = `rgb(${color.slice(0, 3).join()})`;
  on.fillRect(0, 0, 8, 8);
  return on.getImageData(0, 0, 8, 8).data.every((v, i) => v === color[i % 4]);
}
/**
 * The pixels of a JPEG by the browser's own decoder, which is much faster than the one in JavaScript; null where it is missing or fails,
 * or where the page cannot read them.
 * Its colors differ a little from browser to browser, so it is only for pictures that one looks at. They are taken over in stripes: a
 * second whole copy would need 48 MB for a photo of 12 million pixels, and Safari limits the size of a canvas.
 */
async function byBrowser(data: Uint8Array, w: number, h: number, channels: number): Promise<Uint8Array | null> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return null;
  let m: ImageBitmap | null = null;
  try {
    m = await createImageBitmap(new Blob([plainJpeg(data)], { type: 'image/jpeg' }), { colorSpaceConversion: 'none' });
    const rows = Math.min(h, 256);
    const on = new OffscreenCanvas(w, rows).getContext('2d', { alpha: false, willReadFrequently: true });
    if (!on || m.width !== w || m.height !== h || !givesBack(on)) return null;
    const out = new Uint8Array(w * h * channels);
    for (let y = 0; y < h; y += rows) {
      const n = Math.min(rows, h - y);
      on.drawImage(m, 0, -y);
      const rgba = on.getImageData(0, 0, w, n).data;
      for (let c = 0; c < channels; c++) for (let i = c, o = (c * h + y) * w, end = o + w * n; o < end; i += 4, o++) out[o] = rgba[i]!;
    }
    return out;
  } catch {
    return null;
  } finally {
    m?.close();
  }
}
async function jpegPlane(f: Readable, h: Head, quick?: boolean): Promise<Plane> {
  const data = await bytes(f);
  let scans = 0;
  for (let i = data.indexOf(0xff); i >= 0; i = data.indexOf(0xff, i + 1)) if (data[i + 1] === 0xda) scans++;
  if (scans > READ_LIMITS.jpegScans) throw new ReadError(`${f.name} has ${scans} scans: the file is damaged`);
  const stored: [number, number] = h.orientation >= 5 ? [h.height, h.width] : [h.width, h.height];
  const fast = quick && (await byBrowser(data, ...stored, h.channels));
  if (fast) return turned({ width: stored[0], height: stored[1], data: fast }, h.orientation, h.channels);
  const m = await import('jpeg-js');
  const decode = m.decode ?? (m as unknown as { default: typeof m }).default.decode;
  const mp = READ_LIMITS.jpegPixels / 1e6;
  let p: { width: number; height: number; data: Uint8Array };
  try {
    p = decode(data, { useTArray: true, formatAsRGBA: false, maxResolutionInMP: mp, maxMemoryUsageInMB: 3000 });
  } catch (e) {
    throw new ReadError(`${f.name} could not be decoded: it is damaged or an unusual JPEG (${(e as Error).message})`);
  }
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
    plane: (f: Readable, h: Head, quick?: boolean) => Promise<Plane>,
  ): OpenFiles =>
  async (files, _, quick) => {
    const f = files[0]!;
    const h = head(await bytes(f, Math.min(headBytes, f.size)), f.name);
    checkSize(h.width, h.height, 1, h.channels, h.dtype);
    const turn = h.orientation > 1;
    return {
      info: {
        format,
        shape: 'plane',
        dtype: h.dtype,
        channels: h.channels === 3 ? ['red', 'green', 'blue'].map((name) => ({ name })) : [{ name: 'image' }],
        rgb: h.channels === 3,
        size: [1, h.height, h.width],
        voxel: [null, null, null],
        notes: [
          ...(h.note ? [h.note] : []),
          ...(turn ? ['Turned as the camera noted in the file; all coordinates are those of the turned image.'] : []),
        ],
        ...(turn ? { planes: [{ name: f.name, orientation: h.orientation }] } : {}),
        ...(h.hint ? { hint: h.hint } : {}),
      },
      plane: () => plane(f, h, quick),
    };
  };
export const openPng = opener('PNG', pngHead, 1 << 16, pngPlane);
export const openJpeg = opener('JPEG', jpegHead, 1 << 20, jpegPlane);
