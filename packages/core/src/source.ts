// The one description of an image that the app reads (docs/design/DATA-SOURCES.md, issue #269): what it is, its axes, voxel size,
// data type, channels and levels, and what the file does not say. A reader (packages/readers) makes it together with a function that
// returns the stored values of a box. Pure: no DOM, no network, no decoding.
import type { DataType, LevelGeometry, PrecomputedInfo } from './volumes.js';
import type { BesideImage, StatedPlace } from './together.js';
import type { ZarrPart } from './zarrimage.js';

/** `volume`: planes at known distances of one body; `sections`: planes that are not aligned; `plane`: one 2-D image. */
export type VolumeShape = 'volume' | 'sections' | 'plane';

/** One level: shape and spacing in z, y, x, and how many level-0 voxels one of its voxels spans on each axis. */
export interface VolumeLevel extends LevelGeometry {
  shape: [number, number, number];
  /** um; an axis whose size is not known counts pixels (1 at level 0) */
  sp: [number, number, number];
  factor: [number, number, number];
}
/** A file as a project names it again. */
export interface FileRef {
  name: string;
  size: number;
  /**
   * what its content is, `<kind>:<value>`: `dandi-etag:...` as the archive gives it, `sha256:...`, or `sha256-samples:...` for a large
   * file from the computer (of its size and FINGERPRINT.samples parts). `dandi-zarr:...`: the archive's checksum of a whole Zarr.
   * `dandi-blob:...`, `dandi-zarr-id:...`: the id of the content, while the archive has no checksum
   */
  digest: string;
  /** a file of the DANDI archive: where it is listed, and its address */
  dandi?: { dandiset: string; version: string; asset: string; path: string };
  url?: string;
  /** a file on the person's computer: the folder they chose (its name) and the path in it. Never part of a link */
  local?: { folder: string; path: string };
}
/** How the files are read; part of the identity of the image, because it changes which pixel is where. */
export interface ReadOptions {
  /** the planes in reverse order */
  reverse?: boolean;
  /** which image series (OME-TIFF) and time point */
  series?: number;
  time?: number;
  /** OME-Zarr images that name one space, as a stack all the same: a person wants to see them side by side */
  apart?: true;
}
/** EXIF and TIFF orientation: 1 as stored, 2 to 8 turned or mirrored. */
export type Orientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
/**
 * How an image of a stack is laid on the others (issue #280): images of one `set` share a common plane, in um. A place that lies (u, v) um from
 * the middle of the image comes to x + a u + c v, y + b u + d v. The pixels stay as they are: only the view is turned.
 */
export interface PlaneAlign {
  set: number;
  /** a, b, c, d: turn, mirror, size, and stretch in one */
  m: readonly [number, number, number, number];
  x: number;
  y: number;
  /**
   * `file`: the files state it; `hand`: a person laid it; `outline`: only the outline of the tissue was fitted, a start for a person;
   * `software`: fitted, not checked; `center`: nothing says where it lies, and it keeps its place in the middle because others are laid on it
   */
  how: 'file' | 'hand' | 'outline' | 'software' | 'center';
}
/**
 * What is known about one plane of a stack. In a stack of sections some neighbors are the same section in another contrast and some
 * are nearby sections, so an index and one plane distance do not describe it. Everything but the index is optional.
 */
export interface PlaneInfo {
  /** its file, or a name from the file */
  name?: string;
  /** which physical section it shows: planes with the same section show the same tissue */
  section?: string;
  /** stain or contrast (darkfield, Nissl, ...) */
  contrast?: string;
  /** um along the cut from the first plane */
  position?: number;
  /** how `position` and `section` are known */
  from?: 'measured' | 'stated' | 'assumed';
  /** uncertainty of `position` (um), when it is known */
  error?: number;
  /** the orientation the file states; the pixels are shown, annotated and exported turned by it (all coordinates are of the turned image) */
  orientation?: Orientation;
  /** its own height and width, when the planes of a stack differ: it stands at the upper left, with 0 around it */
  size?: [number, number];
  /** um per pixel of this image, when the images of a stack have different ones (the stack itself then counts pixels) */
  pixel?: number;
  align?: PlaneAlign;
}
export interface VolumeInfo {
  /** what labels, runs and approvals are tied to (fileVolumeId) */
  id: string;
  /** shown to the person */
  name: string;
  /** what it is, for images that belong together and are known as one thing: named in the top bar in place of the file */
  title?: string;
  format: string;
  shape: VolumeShape;
  dtype: DataType;
  /** samples per voxel; `rgb` when the three are one color image */
  channels: { name: string; color?: string }[];
  rgb: boolean;
  /** z, y, x voxels of level 0 */
  size: [number, number, number];
  /** um per voxel (z, y, x); null: not known */
  voxel: [number | null, number | null, number | null];
  /** smallest and largest stored value, when the file says so or it was measured */
  range: [number, number] | null;
  files: FileRef[];
  options: ReadOptions;
  /**
   * OME-Zarr: for each file 6 hex digits of its checksum, or 6 dots while the archive has none. They change with any part of the file, also
   * when only its description changed. The id does not. So saved work still opens, and the page can say that a file is another one than it was
   */
  content?: string;
  /** ids that this image had in earlier states of the site (formerTexts) */
  former?: string[];
  /** one per plane, in the order shown; left out when nothing is known */
  planes?: PlaneInfo[];
  /** plain sentences for the person: what was assumed or left out */
  notes: string[];
  /** an OME-Zarr that the viewer reads itself (zarrimage.ts): one part, or one per slide of a stack */
  zarr?: ZarrPart[];
  /** its files hold the channels apart from each other: each is a layer of its own, and they are added up on screen */
  apart?: boolean;
  /** other images that are open with this one, each a layer (together.ts). Labels and outlines belong to this one */
  beside?: BesideImage[];
  /**
   * the scene file of the dataset that says where they lie, what it calls them (by the id of the Zarr), and the places it names (z, y, x in
   * voxels of this image)
   */
  scene?: { file: FileRef; title: string; names: Record<string, string>; points: { name: string; at: [number, number, number] }[] };
  /** OME-Zarr: the image's own coordinate system, by its name in the file, and where its voxels lie in it (um) */
  system?: StatedPlace;
}

/** The id of an image opened from files: `f` and 64 hex digits. */
export const FILE_VOLUME_ID = /^f[0-9a-f]{64}$/;
type Voxel = VolumeInfo['voxel'];
/**
 * The volume id in the address of an opened image: its id, `.`, and the voxel size (z_y_x in um, `p` for an axis in pixels). The size is
 * part of the address, so correcting it gives another address: nothing that was served with the old size is used again.
 */
export const fileVolumeAddress = (id: string, voxel: Voxel): string =>
  `${id}.${voxel.map((v) => (v === null ? 'p' : v.toFixed(9).replace(/\.?0+$/, ''))).join('_')}`;
const SIZE = '(p|\\d{1,7}(?:\\.\\d{1,9})?)';
const ADDRESS = new RegExp(`^(f[0-9a-f]{64})\\.${SIZE}_${SIZE}_${SIZE}$`);
export function parseFileVolumeAddress(text: string): { id: string; voxel: Voxel } | null {
  const m = ADDRESS.exec(text);
  if (!m) return null;
  const voxel = [m[2], m[3], m[4]].map((v) => (v === 'p' ? null : Number(v))) as Voxel;
  return voxel.some((v) => v === 0) ? null : { id: m[1]!, voxel };
}

/** at most 32 MB are read of a file, so that a stack of a hundred large sections is checked in seconds */
export const FINGERPRINT = { wholeBytes: 32 << 20, samples: 32, sampleBytes: 1 << 20 } as const;
/** The parts of a file a sampled fingerprint reads: evenly spread, the first and the last megabyte included. */
export function sampleRanges(size: number): [number, number][] {
  const { samples: n, sampleBytes: b } = FINGERPRINT;
  return Array.from({ length: n }, (_, i) => {
    const at = Math.floor(((size - b) * i) / (n - 1));
    return [at, at + b] as [number, number];
  });
}

const BLOB = /^https:\/\/dandiarchive\.s3\.amazonaws\.com\/blobs\/[0-9a-f]{3}\/[0-9a-f]{3}\/([0-9a-f-]{36})$/;
/**
 * What the id is the hash of: the files in reading order (not their names) and the options that move pixels. A file of the archive counts by
 * the archive's lasting id of it, never by its checksum or size, which a background task computes after an upload. An OME-Zarr also counts by
 * the axes and sizes of its levels, which say where each pixel is: it stays the same image when its description is changed (issue #320).
 */
export const identityText = (files: readonly FileRef[], options: ReadOptions, zarr?: readonly ZarrPart[]): string =>
  JSON.stringify([
    'allineate.image/2',
    files.map((f, i) => {
      if (zarr?.[i]) return ['zarr', zarr[i].zarr, zarr[i].axes, zarr[i].levels.map((l) => l.shape)];
      const blob = BLOB.exec(f.url ?? '')?.[1];
      return blob ? ['blob', blob] : [f.size, f.digest];
    }),
    orderOf(options),
  ]);
const orderOf = (o: ReadOptions) => [!!o.reverse, o.series ?? 0, o.time ?? 0];
/**
 * The same for the ids that files of the archive had before: from size and checksum, and from the Zarr id while the archive had none.
 * Labels that were saved with such an id find their image again. To be removed before a release.
 */
export const formerTexts = (files: readonly FileRef[], options: ReadOptions, zarr?: readonly ZarrPart[]): string[] =>
  [files.map((f) => [f.size, f.digest]), ...(zarr ? [zarr.map((z) => [0, `dandi-zarr-id:${z.zarr}`])] : [])].map((l) =>
    JSON.stringify(['allineate.image/1', l, orderOf(options)]),
  );
const UNKNOWN = '......';
/** `content` of OME-Zarrs; `hash`: a text to `f` and hex digits, as for the id */
export const contentOf = async (files: readonly FileRef[], hash: (text: string) => Promise<string>): Promise<string> =>
  (await Promise.all(files.map(async (f) => (f.digest.startsWith('dandi-zarr:') ? (await hash(f.digest)).slice(1, 7) : UNKNOWN)))).join('');
export const CONTENT = /^(?:[0-9a-f]{6}|\.{6})+$/;
/** Whether the files of an image changed between two states, file by file; `unknown`: none is seen to have changed, and one has no checksum. */
export function contentChange(was: string | undefined, now: string | undefined): 'same' | 'changed' | 'unknown' {
  if (was === now && !was?.includes('.')) return 'same';
  const parts = (s = '') => (CONTENT.test(s) ? (s.match(/.{6}/g) ?? []) : []);
  const [a, b] = [parts(was), parts(now)];
  const both = a.length === b.length ? a.flatMap((x, i) => (x === UNKNOWN || b[i] === UNKNOWN ? [] : [x === b[i]])) : [];
  return both.includes(false) ? 'changed' : 'unknown';
}

/** Levels made by averaging 2 x 2 pixels in the plane until the plane is at most `target` pixels wide and high; planes are never mixed. */
export function planeLevels(
  size: readonly [number, number, number],
  voxel: readonly [number | null, number | null, number | null],
  target = 1024,
): VolumeLevel[] {
  const [nz, ny, nx] = size;
  const out: VolumeLevel[] = [];
  for (let f = 1; ; f *= 2) {
    const shape: [number, number, number] = [nz, Math.ceil(ny / f), Math.ceil(nx / f)];
    out.push({ shape, factor: [1, f, f], sp: [voxel[0] ?? 1, (voxel[1] ?? 1) * f, (voxel[2] ?? 1) * f] });
    if (Math.max(shape[1], shape[2]) <= target) return out;
  }
}

/** `info` of an opened image. Axes without a known size count pixels: `pixelAxes` (x, y, z) says which (served without a unit, zarrface.ts). */
export function volumeInfoJson(v: VolumeInfo, levels: readonly VolumeLevel[]): PrecomputedInfo {
  return {
    '@type': 'neuroglancer_multiscale_volume',
    type: 'image',
    data_type: v.dtype,
    num_channels: v.channels.length,
    pixelAxes: [v.voxel[2] === null, v.voxel[1] === null, v.voxel[0] === null],
    scales: levels.map((L, l) => ({
      key: String(l),
      size: [L.shape[2], L.shape[1], L.shape[0]],
      resolution: [L.sp[2] * 1000, L.sp[1] * 1000, L.sp[0] * 1000],
      chunk_sizes: [[256, 256, 1]],
      encoding: 'raw',
      voxel_offset: [0, 0, 0],
    })),
  };
}

/** The factor of level `l` of a volume (z, y, x), or 2^l on every axis for volumes that do not say (the light-sheet strips). */
export const levelFactor = (
  levels: readonly (LevelGeometry & { factor?: readonly number[] })[],
  l: number,
): number | [number, number, number] => {
  const f = levels[l]?.factor;
  return f ? [f[0] ?? 1, f[1] ?? 1, f[2] ?? 1] : 2 ** l;
};
