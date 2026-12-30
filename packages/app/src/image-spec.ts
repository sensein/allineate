// An opened image as links and project files name it (issue #269): which assets of the archive, in which order, and what the person said
// about them. It is untrusted when it is read back: only the asset ids are used, the archive says the rest again, and the id of the
// image must come out the same. Pure but for the injected `get`.
import {
  CONTENT,
  FILE_VOLUME_ID,
  laidAgain,
  layByHand,
  readHand,
  type BesideImage,
  type HandAlign,
  type FileRef,
  type Orientation,
  type PlaneInfo,
  type ReadOptions,
  type VolumeInfo,
  type VolumeShape,
} from '@allineate/core';
import { bidsProperties } from './bids.js';
import { readAlign } from './compare/align.js';
import { tellApart, type Placed } from './compare/together.js';
import { assetOf, folderFiles, getJson, type DandiItem, type Get, type Listed } from './dandi.js';
import { guessFacts, type Facts } from './facts.js';
import { lengthen } from './short-spec.js';
import { folderOf } from './side-files.js';

export interface SpecAsset {
  /** '' in a link that names many files by their paths alone (short-spec.ts) */
  asset: string;
  dandiset: string;
  version: string;
  /** its place in the dandiset: the archive can give a file another asset id when it is uploaded again (issue #320) */
  path?: string;
}
export interface SpecLocal {
  path: string;
  size: number;
  digest: string;
}
export interface ImageSpec {
  /** 1: before ids were made from the archive's lasting ids; its id says nothing about the files then */
  v: 1 | 2;
  id: string;
  /** files of the archive, or of a folder on the computer (then a project file only: a link never holds them) */
  files: SpecAsset[] | SpecLocal[];
  /** images that are open beside the first one, each a layer; `files` holds one then */
  beside?: SpecAsset[];
  /** where a person aligned them, one per image beside the first; null: as the files say */
  hand?: (HandAlign | null)[];
  /** the scene file that says where they lie, and its digest when the view was saved */
  scene?: SpecAsset & { digest?: string };
  /** the name of that folder */
  folder?: string;
  /** what the files of an OME-Zarr held (VolumeInfo.content) */
  content?: string;
  options: ReadOptions;
  voxel: VolumeInfo['voxel'];
  shape: VolumeShape;
  /** what is known per plane, in the order shown (names and sizes come from the files) */
  planes?: Pick<PlaneInfo, 'section' | 'contrast' | 'position' | 'from' | 'error' | 'pixel' | 'align'>[];
}
export const SPEC_FILES = 5000;
const SPEC_BESIDE = 23;

const assetIn = (f: FileRef): SpecAsset => ({
  asset: f.dandi?.asset ?? '',
  dandiset: f.dandi?.dandiset ?? '',
  version: f.dandi?.version ?? '',
  ...(f.dandi?.dandiset && f.dandi.path ? { path: f.dandi.path } : {}),
});
export function specOf(v: VolumeInfo): ImageSpec {
  const all = v.planes?.map(({ section, contrast, position, from, error, pixel, align }) => ({
    section,
    contrast,
    position,
    from,
    error,
    pixel,
    align,
  }));
  // the planes of one file mostly have the same facts: said once, or the link of a volume of thousands of planes would not fit anywhere
  const first = JSON.stringify(all?.[0]);
  const planes = all && v.files.length === 1 && all.every((p) => JSON.stringify(p) === first) ? all.slice(0, 1) : all;
  return {
    v: 2,
    id: v.id,
    ...(v.files[0]?.local
      ? { files: v.files.map((f) => ({ path: f.local?.path ?? f.name, size: f.size, digest: f.digest })), folder: v.files[0].local.folder }
      : { files: v.files.map(assetIn) }),
    ...(v.beside?.length ? { beside: v.beside.map((b) => assetIn(b.file)) } : {}),
    ...(v.beside?.some((b) => b.hand) ? { hand: v.beside.map((b) => b.hand ?? null) } : {}),
    ...(v.scene && v.beside?.length ? { scene: { ...assetIn(v.scene.file), digest: v.scene.file.digest } } : {}),
    ...(v.content ? { content: v.content } : {}),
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

/** a path in a dandiset, or undefined when it is not one */
export const placeIn = (x: unknown): string | undefined =>
  typeof x === 'string' && x.length <= 1000 && x.split('/').every((p) => p && p !== '.' && p !== '..') ? x : undefined;

/** the files on a computer that a spec names, or null when it names files of the archive */
export const localFiles = (s: ImageSpec): SpecLocal[] | null => ('asset' in s.files[0]! ? null : (s.files as SpecLocal[]));
function readLocal(f: unknown): SpecLocal | null {
  const o = isObj(f) ? f : {};
  const { path, size: bytes, digest } = o;
  return typeof path === 'string' &&
    path.length <= 1000 &&
    path.split('/').every((p) => p && p !== '.' && p !== '..') &&
    Number.isSafeInteger(bytes) &&
    (bytes as number) > 0 &&
    typeof digest === 'string' &&
    /^sha256(-samples)?:[0-9a-f]{64}$/.test(digest)
    ? { path, size: bytes as number, digest }
    : null;
}
/** A spec from a link or a file, checked; throws with the reason. */
export function readSpec(given: unknown): ImageSpec {
  const bad = (why: string): never => {
    throw new Error(`the image is not described in a way this page reads (${why})`);
  };
  if (!isObj(given) || (given.v !== 1 && given.v !== 2)) return bad('version');
  const x = lengthen(given);
  // files that are named by their paths have no asset id
  const byPath = new Set<unknown>(
    [given.files, given.beside].flatMap((l, i) => (isObj(l) ? (([x.files, x.beside][i] as unknown[] | null) ?? []) : [])),
  );
  if (typeof x.id !== 'string' || !FILE_VOLUME_ID.test(x.id)) return bad('id');
  if (!Array.isArray(x.files) || !x.files.length || x.files.length > SPEC_FILES) return bad('files');
  const local = isObj(x.files[0]) && !('asset' in x.files[0]);
  const own = local ? x.files.map((f: unknown) => readLocal(f) ?? bad('a file')) : null;
  const readAsset = (f: unknown): SpecAsset => {
    const o = isObj(f) ? f : {};
    const named = byPath.has(f);
    if (typeof o.asset !== 'string' || (!named && !UUID.test(o.asset))) return bad('an asset id');
    const dandiset = typeof o.dandiset === 'string' && /^\d{6}$/.test(o.dandiset) ? o.dandiset : '';
    const version = typeof o.version === 'string' && /^(draft|\d+\.\d+\.\d+)$/.test(o.version) ? o.version : '';
    const path = dandiset && version ? placeIn(o.path) : undefined;
    if (named && !path) return bad('a path');
    return { asset: o.asset, dandiset, version, ...(path ? { path } : {}) };
  };
  const assets = (own ? [] : x.files).map(readAsset);
  if (x.beside !== undefined && (!Array.isArray(x.beside) || x.beside.length > SPEC_BESIDE || own || assets.length !== 1))
    return bad('the images beside it');
  const beside = Array.isArray(x.beside) ? x.beside.map(readAsset) : [];
  if (x.hand !== undefined && (!Array.isArray(x.hand) || x.hand.length !== beside.length)) return bad('the alignment');
  const hand = Array.isArray(x.hand) ? x.hand.map((q: unknown) => (q === null ? null : (readHand(q) ?? bad('the alignment')))) : [];
  if (x.scene !== undefined && !beside.length) return bad('the scene');
  const digest = isObj(x.scene) ? text(x.scene.digest, 200) : undefined;
  const scene = x.scene === undefined ? null : { ...readAsset(x.scene), ...(digest ? { digest } : {}) };
  const p = isObj(x.options) ? x.options : {};
  const count = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 && (v as number) < 1e5 ? (v as number) : 0);
  const options: ReadOptions = {
    ...(p.reverse === true ? { reverse: true } : {}),
    ...(count(p.series) ? { series: count(p.series) } : {}),
    ...(count(p.time) ? { time: count(p.time) } : {}),
    ...(p.apart === true ? { apart: true as const } : {}),
  };
  const v = Array.isArray(x.voxel) ? x.voxel : [];
  const planes = Array.isArray(x.planes)
    ? x.planes.slice(0, 20000).map((q: unknown) => {
        const o = isObj(q) ? q : {};
        const from: PlaneInfo['from'] = o.from === 'measured' || o.from === 'stated' || o.from === 'assumed' ? o.from : undefined;
        return {
          section: text(o.section, 80),
          contrast: text(o.contrast, 80),
          position: num(o.position),
          error: num(o.error),
          from,
          pixel: size(o.pixel) ?? undefined,
          align: readAlign(o.align),
        };
      })
    : undefined;
  return {
    v: given.v,
    id: x.id,
    files: own ?? assets,
    ...(beside.length ? { beside } : {}),
    ...(hand.some(Boolean) ? { hand } : {}),
    ...(scene ? { scene } : {}),
    ...(own ? { folder: text(x.folder, 200) ?? 'folder' } : {}),
    ...(typeof x.content === 'string' && x.content.length <= 6 * SPEC_FILES && CONTENT.test(x.content) ? { content: x.content } : {}),
    options,
    voxel: [size(v[0]), size(v[1]), size(v[2])],
    shape: x.shape === 'volume' || x.shape === 'plane' ? x.shape : 'sections',
    ...(planes ? { planes } : {}),
  };
}

/**
 * The files of a spec, asked from the archive again: what stands at its path now, else its asset. A dandiset and version are kept only when
 * they hold the file: anybody can write a number into a link.
 */
export async function itemsOfSpec(files: readonly SpecAsset[], get: Get = getJson): Promise<{ item: DandiItem; file: FileRef }[]> {
  const out = new Array<{ item: DandiItem; file: FileRef }>(files.length);
  const folders = new Map<string, Promise<Listed[]>>();
  const beside = (f: SpecAsset, path: string): Promise<Listed[]> => {
    if (!f.dandiset || !f.version) return Promise.resolve([]);
    const key = `${f.dandiset}/${f.version}/${folderOf(path)}`;
    let p = folders.get(key);
    if (!p) folders.set(key, (p = folderFiles(f.dandiset, f.version, folderOf(path), get)));
    // a file that is named by its path alone is lost without this list
    return f.asset ? p.catch(() => []) : p;
  };
  let k = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, files.length) }, async () => {
      while (k < files.length) {
        const i = k++;
        const f = files[i]!;
        const now = f.path ? (await beside(f, f.path)).find((x) => x.path === f.path) : undefined;
        if (!now && !f.asset) throw new Error(`DANDI:${f.dandiset} no longer has the file ${f.path!}`);
        const { item, digest } = await assetOf(now?.asset ?? f.asset, get);
        const held = !!now || (await beside(f, item.path)).some((x) => x.asset === item.id);
        const dandi = { asset: item.id, dandiset: held ? f.dandiset : '', version: held ? f.version : '', path: item.path };
        out[i] = { item, file: { name: item.name, size: item.size, digest, url: item.url, dandi } };
      }
    }),
  );
  return out;
}
export const filesOfSpec = async (s: { files: readonly SpecAsset[] }, get: Get = getJson): Promise<FileRef[]> =>
  (await itemsOfSpec(s.files, get)).map((x) => x.file);

/** a note that says how the pixel size is known */
const SIZE_NOTE = /^Pixel size: /;
/** The files to which a spec gives another section or contrast than their name does, or `listed`: what the site's own lists say. */
export const renamedPlanes = (s: ImageSpec, files: readonly FileRef[], listed: readonly (Facts | undefined)[] = []): number[] =>
  s.planes?.length === files.length
    ? files.flatMap((f, i) => {
        const path = f.dandi?.path ?? f.local?.path ?? f.name;
        const [own, guess] = [bidsProperties(path), f.local ? guessFacts(path) : {}];
        const [section, contrast] = [
          listed[i]?.section ?? own.sample ?? guess.section,
          listed[i]?.contrast ?? own.contrast ?? guess.contrast,
        ];
        const p = s.planes![s.options.reverse ? files.length - 1 - i : i]!;
        return (section !== undefined && p.section !== section) || (contrast !== undefined && p.contrast !== contrast) ? [i] : [];
      })
    : [];
/** What a link or project file says about such planes, for the person. The name of the file stands in full: it can be one part of a section. */
export function renamedPlanesText(s: ImageSpec, files: readonly FileRef[], at: readonly number[], from: string): string {
  if (!at.length) return '';
  const i = at[0]!;
  const p = s.planes![s.options.reverse ? files.length - 1 - i : i]!;
  const said = [p.section && `section ${p.section}`, p.contrast].filter(Boolean).join(', ') || 'no section and no stain';
  const more = at.length === 1 ? '' : `, and names ${at.length - 1} more image${at.length === 2 ? '' : 's'} differently`;
  return `The ${from} says "${said}" for the file ${files[i]!.name}${more}. That is not what the file name or the list of this site says.`;
}

/** The description to show: what the reader found, with what the person or the side files said. */
export function describe(
  read: VolumeInfo,
  said: { voxel?: VolumeInfo['voxel']; shape?: VolumeShape; planes?: readonly PlaneInfo[]; hand?: ImageSpec['hand'] },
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
    // its own pixel size: what the file says before what stands beside it; none when the stack has one
    const one = (said.voxel ?? read.voxel)[2] !== null || read.size[0] === 1;
    p.pixel = one ? undefined : (q?.pixel ?? own?.pixel);
    return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) as PlaneInfo;
  });
  const known = planes.some((p) => Object.keys(p).length);
  const voxel = said.voxel ?? read.voxel;
  const hand = (b: BesideImage, i: number): BesideImage => {
    const h = said.hand?.[i];
    const laid = h ? layByHand(b, h, { size: read.size, voxel }) : b;
    return typeof laid === 'string' ? b : laid;
  };
  const beside = laidAgain({ ...read, voxel })?.map(hand);
  return {
    ...read,
    voxel,
    ...(beside ? { beside } : {}),
    // where a pixel size came from is not said of another one
    notes:
      said.voxel && (said.voxel[1] !== read.voxel[1] || said.voxel[2] !== read.voxel[2])
        ? read.notes.filter((n) => !SIZE_NOTE.test(n))
        : read.notes,
    shape: read.size[0] === 1 ? 'plane' : (said.shape ?? read.shape),
    ...(known ? { planes } : {}),
  };
}
/** What tells which images of a stack belong together (compare/together.ts): the subject and the folder stand in the path of the file. */
export function placedOf(v: Pick<VolumeInfo, 'size' | 'files' | 'options' | 'planes'>): Placed[] {
  return Array.from({ length: v.size[0] }, (_, z) => {
    const { section, contrast, position, from } = v.planes?.[z] ?? {};
    const path = planePath(v, z) ?? '';
    const { subject } = bidsProperties(path);
    return { section, contrast, position, from, folder: folderOf(path), ...(subject !== undefined ? { subject: String(subject) } : {}) };
  });
}
/** the file of a plane with its folders, when the image has one file per plane */
export function planePath(v: Pick<VolumeInfo, 'size' | 'files' | 'options'>, z: number): string | undefined {
  const f = v.files.length === v.size[0] ? v.files[v.options.reverse ? v.files.length - 1 - z : z] : undefined;
  return f && (f.local?.path ?? f.dandi?.path ?? f.name);
}
/**
 * One line about a plane: its number, section, contrast, place, and its file when nothing else names it, or when another plane's file
 * has the same name (then with its folder).
 */
export function planeText(v: Pick<VolumeInfo, 'size' | 'planes' | 'voxel' | 'files' | 'options'>, z: number): string {
  const p = v.planes?.[z];
  const twice = p?.name !== undefined && v.planes!.some((q, i) => i !== z && q.name === p.name);
  // parts and runs of one section in one stain
  const twins = p?.section ? v.planes!.filter((q) => q.section === p.section && q.contrast === p.contrast) : [];
  const at = p?.position ?? (v.voxel[0] !== null ? z * v.voxel[0] : undefined);
  // the planes of a volume are not sections: its name says which sample it is
  const block = v.size[0] > 1 && v.files.length === 1;
  const what = [
    p?.section && !block ? `section ${p.section}` : '',
    p?.contrast ?? '',
    twins.length > 1 && !twice
      ? tellApart(
          p!.name ?? '',
          twins.map((q) => q.name ?? ''),
        )
      : '',
    at !== undefined && v.size[0] > 1 ? `${+(at / 1000).toFixed(3)} mm${p?.from === 'assumed' ? ' (assumed)' : ''}` : '',
    twice ? (planePath(v, z) ?? p.name) : !p?.section && p?.name ? p.name : '',
  ].filter(Boolean);
  return `Plane ${z} (0–${v.size[0] - 1})${what.length ? `: ${what.join(', ')}` : ''}`;
}
