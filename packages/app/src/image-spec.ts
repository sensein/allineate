// An opened image as links and project files name it (issue #269): which assets of the archive, in which order, and what the person said
// about them. It is untrusted when it is read back: only the asset ids are used, the archive says the rest again, and the id of the
// image must come out the same. Pure but for the injected `get`.
import {
  FILE_VOLUME_ID,
  type FileRef,
  type Orientation,
  type PlaneInfo,
  type ReadOptions,
  type VolumeInfo,
  type VolumeShape,
} from '@hwseg/core';
import { bidsProperties } from './bids.js';
import { assetOf, folderFiles, folderOf, getJson, type Get, type Listed } from './dandi.js';

export interface ImageSpec {
  v: 1;
  id: string;
  files: { asset: string; dandiset: string; version: string }[];
  options: ReadOptions;
  voxel: VolumeInfo['voxel'];
  shape: VolumeShape;
  /** what is known per plane, in the order shown (names and sizes come from the files) */
  planes?: Pick<PlaneInfo, 'section' | 'contrast' | 'position' | 'from' | 'error'>[];
}
export const SPEC_FILES = 5000;

export function specOf(v: VolumeInfo): ImageSpec {
  const planes = v.planes?.map(({ section, contrast, position, from, error }) => ({ section, contrast, position, from, error }));
  return {
    v: 1,
    id: v.id,
    files: v.files.map((f) => ({ asset: f.dandi?.asset ?? '', dandiset: f.dandi?.dandiset ?? '', version: f.dandi?.version ?? '' })),
    options: v.options,
    voxel: v.voxel,
    shape: v.shape,
    ...(planes?.some((p) => Object.values(p).some((x) => x !== undefined)) ? { planes } : {}),
  };
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const size = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) && x >= 1e-6 && x <= 1e6 ? x : null);
const text = (x: unknown, n: number) => (typeof x === 'string' && x ? x.slice(0, n) : undefined);
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);

/** A spec from a link or a file, checked; throws with the reason. */
export function readSpec(x: unknown): ImageSpec {
  const bad = (why: string): never => {
    throw new Error(`the image is not described in a way this page reads (${why})`);
  };
  if (!isObj(x) || x.v !== 1) return bad('version');
  if (typeof x.id !== 'string' || !FILE_VOLUME_ID.test(x.id)) return bad('id');
  if (!Array.isArray(x.files) || !x.files.length || x.files.length > SPEC_FILES) return bad('files');
  const files = x.files.map((f: unknown) => {
    const o = isObj(f) ? f : {};
    if (typeof o.asset !== 'string' || !UUID.test(o.asset)) return bad('an asset id');
    const dandiset = typeof o.dandiset === 'string' && /^\d{6}$/.test(o.dandiset) ? o.dandiset : '';
    const version = typeof o.version === 'string' && /^(draft|\d+\.\d+\.\d+)$/.test(o.version) ? o.version : '';
    return { asset: o.asset, dandiset, version };
  });
  const p = isObj(x.options) ? x.options : {};
  const count = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 && (v as number) < 1e5 ? (v as number) : 0);
  const options: ReadOptions = {
    ...(p.reverse === true ? { reverse: true } : {}),
    ...(count(p.series) ? { series: count(p.series) } : {}),
    ...(count(p.time) ? { time: count(p.time) } : {}),
  };
  const v = Array.isArray(x.voxel) ? x.voxel : [];
  const planes = Array.isArray(x.planes)
    ? x.planes.slice(0, 20000).map((q: unknown) => {
        const o = isObj(q) ? q : {};
        const from: PlaneInfo['from'] = o.from === 'measured' || o.from === 'stated' || o.from === 'assumed' ? o.from : undefined;
        return { section: text(o.section, 80), contrast: text(o.contrast, 80), position: num(o.position), error: num(o.error), from };
      })
    : undefined;
  return {
    v: 1,
    id: x.id,
    files,
    options,
    voxel: [size(v[0]), size(v[1]), size(v[2])],
    shape: x.shape === 'volume' || x.shape === 'plane' ? x.shape : 'sections',
    ...(planes ? { planes } : {}),
  };
}

/**
 * The files of a spec, asked from the archive again. A dandiset and version are kept only when they hold the file: anybody can write a
 * number into a link.
 */
export async function filesOfSpec(s: Pick<ImageSpec, 'files'>, get: Get = getJson): Promise<FileRef[]> {
  const out = new Array<FileRef>(s.files.length);
  const folders = new Map<string, Promise<Listed[]>>();
  const holds = async (f: ImageSpec['files'][number], path: string) => {
    if (!f.dandiset || !f.version) return false;
    const key = `${f.dandiset}/${f.version}/${folderOf(path)}`;
    let p = folders.get(key);
    if (!p) folders.set(key, (p = folderFiles(f.dandiset, f.version, folderOf(path), get).catch(() => [])));
    return (await p).some((x) => x.asset === f.asset);
  };
  let k = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, s.files.length) }, async () => {
      while (k < s.files.length) {
        const i = k++;
        const f = s.files[i]!;
        const { item, digest } = await assetOf(f.asset, get);
        out[i] = {
          name: item.name,
          size: item.size,
          digest,
          url: item.url,
          dandi: { ...((await holds(f, item.path)) ? f : { asset: f.asset, dandiset: '', version: '' }), path: item.path },
        };
      }
    }),
  );
  return out;
}

/** a note that says how the pixel size is known */
const SIZE_NOTE = /^Pixel size: /;
/** How many planes a spec gives another section or contrast than the name of their file does. */
export const renamedPlanes = (s: ImageSpec, files: readonly FileRef[]): number =>
  s.planes?.length === files.length
    ? files.filter((f, i) => {
        const own = bidsProperties(f.dandi?.path ?? f.name);
        const p = s.planes![i]!;
        return (own.sample !== undefined && p.section !== own.sample) || (own.contrast !== undefined && p.contrast !== own.contrast);
      }).length
    : 0;

/** The description to show: what the reader found, with what the person or the side files said. */
export function describe(
  read: VolumeInfo,
  said: { voxel?: VolumeInfo['voxel']; shape?: VolumeShape; planes?: readonly PlaneInfo[] },
): VolumeInfo {
  const planes = Array.from({ length: read.size[0] }, (_, z): PlaneInfo => {
    const own = read.planes?.[z];
    // one file with several planes: what is said about the file holds for each
    const q =
      said.planes?.length === read.size[0]
        ? said.planes[z]
        : said.planes?.length === 1
          ? { ...said.planes[0], position: undefined, name: undefined }
          : undefined;
    const o = own?.orientation as Orientation | undefined;
    const p: PlaneInfo = { ...own, ...q, name: own?.name ?? q?.name, orientation: o, size: own?.size };
    return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) as PlaneInfo;
  });
  const known = planes.some((p) => Object.keys(p).length);
  return {
    ...read,
    voxel: said.voxel ?? read.voxel,
    // where a pixel size came from is not said of another one
    notes:
      said.voxel && (said.voxel[1] !== read.voxel[1] || said.voxel[2] !== read.voxel[2])
        ? read.notes.filter((n) => !SIZE_NOTE.test(n))
        : read.notes,
    shape: read.size[0] === 1 ? 'plane' : (said.shape ?? read.shape),
    ...(known ? { planes } : {}),
  };
}
/** one line about a plane: its number, section, contrast, place, and its file when nothing else names it */
export function planeText(v: Pick<VolumeInfo, 'size' | 'planes' | 'voxel'>, z: number): string {
  const p = v.planes?.[z];
  const at = p?.position ?? (v.voxel[0] !== null ? z * v.voxel[0] : undefined);
  const what = [
    p?.section ? `section ${p.section}` : '',
    p?.contrast ?? '',
    at !== undefined && v.size[0] > 1 ? `${+(at / 1000).toFixed(3)} mm${p?.from === 'assumed' ? ' (assumed)' : ''}` : '',
    !p?.section && p?.name ? p.name : '',
  ].filter(Boolean);
  return `Plane ${z + 1} of ${v.size[0]}${what.length ? `: ${what.join(', ')}` : ''}`;
}
