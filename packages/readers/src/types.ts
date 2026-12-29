// What a reader of one format gives (docs/design/DATA-SOURCES.md).
import type { DataType, Orientation, ReadOptions, VolumeInfo } from '@allineate/core';

export type Samples = Uint8Array | Int8Array | Uint16Array | Int16Array | Uint32Array | Int32Array | Float32Array;
/** What the readers use of a file: a File, or a file of the archive (remote.ts). */
export interface Readable {
  readonly name: string;
  readonly size: number;
  slice(from?: number, to?: number): { arrayBuffer(): Promise<ArrayBuffer> };
  arrayBuffer(): Promise<ArrayBuffer>;
}
/** A file of the DANDI archive: its address in the archive's storage, and the size its listing gives. */
export interface RemoteRef {
  name: string;
  size: number;
  url: string;
}
export type Input = File | RemoteRef;

/** One decoded plane: samples x fastest, then y, then channel. */
export interface Plane {
  width: number;
  height: number;
  data: Samples;
}
/** What a file says about sizes that may not mean what they say (a print resolution, say): offered to the person, never used unasked. */
export interface SizeHint {
  um: number;
  why: string;
}
export type Described = Pick<VolumeInfo, 'format' | 'shape' | 'dtype' | 'channels' | 'rgb' | 'size' | 'voxel' | 'notes' | 'planes'> & {
  hint?: SizeHint;
  /** other series and time points the files hold (names), when there is more than one */
  series?: string[];
  times?: number;
  /** nothing in the file tells whether its pages are planes of one body */
  shapeUnknown?: boolean;
};
export interface OpenedFiles {
  info: Described;
  /** plane `z` (in file order), all channels */
  plane(z: number): Promise<Plane>;
}
export type OpenFiles = (files: readonly Readable[], options: ReadOptions, quick?: boolean) => Promise<OpenedFiles>;

/** A plane turned as its file states (EXIF orientation 1 to 8), so that there is one orientation to show, annotate and export. */
export function turned(p: Plane, o: Orientation, channels: number): Plane {
  if (o === 1) return p;
  const { width: w, height: h, data } = p;
  const swap = o >= 5;
  const W = swap ? h : w;
  const H = swap ? w : h;
  const out = new (data.constructor as new (n: number) => Samples)(data.length);
  // the stored pixel (x, y) behind the first shown pixel, and the steps for one shown pixel right and down
  const [start, right, down] = {
    2: [w - 1, -1, w],
    3: [w * h - 1, -1, -w],
    4: [(h - 1) * w, 1, -w],
    5: [0, w, 1],
    6: [(h - 1) * w, -w, 1],
    7: [w * h - 1, -w, -1],
    8: [w - 1, w, -1],
  }[o] as [number, number, number];
  for (let c = 0, i = 0; c < channels; c++)
    for (let y = 0; y < H; y++) for (let x = 0, q = c * w * h + start + y * down; x < W; x++, i++, q += right) out[i] = data[q]!;
  return { width: W, height: H, data: out };
}
export const asOrientation = (v: unknown): Orientation =>
  Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 8 ? (v as Orientation) : 1;

/** Caps, checked from the headers before anything is decoded. */
export const READ_LIMITS = {
  files: 5000,
  /** a PNG or JPEG file: it is loaded whole */
  wholeFileBytes: 300e6,
  /** pixels of one plane and its bytes with all channels */
  planePixels: 180e6,
  planeBytes: 720e6,
  planes: 20000,
  /** pages of a TIFF, and strips or tiles of one plane */
  pages: 60000,
  blocks: 100000,
  /** a JPEG needs far more memory to decode than its pixels take */
  jpegPixels: 64e6,
  jpegScans: 200,
  /** planes that an OME description may name, all series together */
  omePlanes: 200000,
  channels: 8,
  /** decoded planes and their coarser levels kept in memory */
  cacheBytes: 768e6,
  xmlChars: 16e6,
} as const;

/** An image this page does not read; the message is for the person. */
export class ReadError extends Error {
  /** `passing`: the file is not the reason, so it can be read another time (no memory, or the reader was stopped) */
  constructor(
    message: string,
    readonly passing = false,
  ) {
    super(message);
    this.name = 'ReadError';
  }
}

const BYTES: Partial<Record<DataType, number>> = { uint8: 1, int8: 1, uint16: 2, int16: 2, uint32: 4, int32: 4, float32: 4 };
export function checkSize(width: number, height: number, planes: number, channels: number, dtype: DataType): void {
  const L = READ_LIMITS;
  const n = width * height;
  if (!(width > 0 && height > 0 && planes > 0)) throw new ReadError('the image has no pixels');
  if (channels > L.channels) throw new ReadError(`the image has ${channels} channels (this page reads up to ${L.channels})`);
  if (planes > L.planes) throw new ReadError(`the image has ${planes} planes (this page reads up to ${L.planes})`);
  if (n > L.planePixels || n * channels * (BYTES[dtype] ?? 8) > L.planeBytes)
    throw new ReadError(
      `a plane has ${width} x ${height} pixels: too large for this page (up to ${Math.round(L.planePixels / 1e6)} million pixels)`,
    );
}

/** Resolutions that programs write for printing or screens; they say nothing about the sample. */
export const isPrintDpi = (dpi: number): boolean =>
  [72, 75, 96, 100, 120, 144, 150, 200, 300, 600, 1200].some((d) => Math.abs(dpi - d) < 0.6);
/** A size from a resolution tag as a hint, or nothing when it is a print resolution. */
export function hintFromUm(um: number, why: string): SizeHint | undefined {
  return um > 0 && Number.isFinite(um) && !isPrintDpi(25400 / um) ? { um: +um.toPrecision(6), why } : undefined;
}
