// OME-Zarr images that Neuroglancer reads itself (issue #242, docs/design/DATA-SOURCES.md "OME-Zarr"): what the page keeps of one, and the
// layer source that puts it on its own pixels. The view counts voxels of level 0 on x, y and z, and voxel i covers i to i + 1, whatever
// place the file states: so shapes, label grids and fills work as on any opened image. Slides become planes of one layer: each source is
// put at its own z. Pure: no DOM, no network; the metadata are read in packages/readers/src/omezarr.ts.
import type { SourceObject, SourceSpec } from './layers.js';
import type { Affine, BesideImage } from './together.js';
import { planeLevels, type VolumeInfo, type VolumeLevel } from './source.js';

/** What a dimension of the array is for the page. `rest`: time and others, of which the first is shown. */
export type ZarrAxis = 'x' | 'y' | 'z' | 'c' | 'rest';
export interface ZarrPart {
  /** the archive's id of the Zarr */
  zarr: string;
  /** address of the multiscale image, with a slash at the end */
  url: string;
  /** Neuroglancer's name of each dimension, in the order of the array */
  names: string[];
  axes: ZarrAxis[];
  /** what is added to Neuroglancer's coordinate of the file to get the voxel, per dimension */
  shift: number[];
  /** z, y, x of each level, finest first */
  levels: { shape: [number, number, number]; factor: [number, number, number] }[];
}

export const ZARR_BASE = 'https://dandiarchive.s3.amazonaws.com/zarr/';
const ZARR_URL =
  /^(?:zarr:\/\/)?https:\/\/dandiarchive\.s3\.amazonaws\.com\/zarr\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/(?:[A-Za-z0-9_.-]+\/)*$/;
/** the archive's id of the Zarr at an address of its storage, or null */
export const zarrIdOf = (url: string): string | null => (/(^|\/)\.{1,2}(\/|$)/.test(url) ? null : (ZARR_URL.exec(url)?.[1] ?? null));

type Dim = [number, string];
const um = (v: number | null): Dim => (v === null ? [1, ''] : [v * 1e-6, 'm']);

/** The source of one part, at plane `z` of a stack (0 for an image alone). */
/** `on`: the image lies on another one, whose voxels the view counts (`matrix`: from its voxels to those) */
function partSource(
  p: ZarrPart,
  voxel: VolumeInfo['voxel'],
  z: number,
  apart: boolean,
  on?: { voxel: VolumeInfo['voxel']; matrix: Affine },
): SourceObject {
  const dims: Record<'x' | 'y' | 'z', Dim> = { z: um(voxel[0]), y: um(voxel[1]), x: um(voxel[2]) };
  const input: [string, Dim][] = [];
  const output: [string, Dim][] = [];
  const shift: number[] = [];
  p.axes.forEach((a, i) => {
    const d: Dim = a === 'c' || a === 'rest' ? [1, ''] : dims[a];
    input.push([p.names[i]!, d]);
    output.push([a === 'c' ? (apart ? CHANNEL : 'c^') : a === 'rest' ? `d${i}'` : a, d]);
    shift.push(p.shift[i]! + (a === 'z' ? z : 0));
  });
  const flat = !p.axes.includes('z');
  if (flat) {
    // Neuroglancer lets a source of fewer dimensions stand in a larger space, one voxel thick
    input.push([PAD, dims.z]);
    output.push(['z', dims.z]);
    shift.push(z);
  }
  const n = shift.length;
  const matrix = shift.map((s, i) => Array.from({ length: n + 1 }, (_, j) => (j === n ? s : +(i === j))));
  if (on) layOn(matrix, output, input, flat ? [...p.axes, 'z'] : p.axes, on);
  return {
    url: `zarr://${p.url}`,
    transform: {
      ...(flat ? { sourceRank: n - 1 } : {}),
      matrix,
      outputDimensions: Object.fromEntries(output),
      inputDimensions: Object.fromEntries(input),
    },
    enableDefaultSubsources: false,
    subsources: { default: true },
  };
}
const ZYX = ['z', 'y', 'x'] as const;
/** The transform of a source on the voxels of another image. In place. Neuroglancer writes lengths over lengths, and the shift in voxels. */
function layOn(
  matrix: number[][],
  output: [string, Dim][],
  input: [string, Dim][],
  axes: readonly ZarrAxis[],
  on: { voxel: VolumeInfo['voxel']; matrix: Affine },
): void {
  const n = axes.length;
  const own = matrix.map((r) => r[n]!);
  axes.forEach((a, i) => {
    const r = ZYX.indexOf(a as 'x');
    if (r < 0) return;
    const to = um(on.voxel[r]!);
    output[i]![1] = to;
    matrix[i] = Array.from({ length: n + 1 }, () => 0);
    matrix[i]![n] = on.matrix[r]![3]!;
    axes.forEach((b, j) => {
      const c = ZYX.indexOf(b as 'x');
      if (c < 0) return;
      const v = on.matrix[r]![c]!;
      matrix[i]![j] = (v * to[0]) / input[j]![1][0];
      matrix[i]![n]! += v * own[j]!;
    });
  });
}
/** The source of an image that is open beside `v`. */
export const besideSource = (b: Pick<BesideImage, 'zarr' | 'voxel' | 'apart' | 'matrix'>, v: Pick<VolumeInfo, 'voxel'>): SourceObject =>
  partSource(b.zarr, b.voxel, 0, !!b.apart, { voxel: v.voxel, matrix: b.matrix });
const PAD = 'plane';
const CHANNEL = "c'";

/** The source of the image layer: one object, or one per slide. */
export function zarrLayerSource(v: Pick<VolumeInfo, 'zarr' | 'voxel' | 'apart'>): SourceSpec {
  const s = (v.zarr ?? []).map((p, i) => partSource(p, v.voxel, i, !!v.apart));
  return s.length === 1 ? s[0]! : s;
}
/** Where a layer stands on the dimensions that are not on screen: at channel `c` when the channels are apart, at the first of all others. */
export function zarrPlace(v: Pick<VolumeInfo, 'zarr' | 'apart'>, c = 0) {
  const at = new Map<string, number>();
  for (const p of v.zarr ?? [])
    p.axes.forEach((a, i) => {
      if (a === 'rest') at.set(`d${i}'`, 0.5);
      else if (a === 'c' && v.apart) at.set(CHANNEL, c + 0.5);
    });
  return at.size ? { localDimensions: Object.fromEntries([...at].map(([k]) => [k, [1, '']])), localPosition: [...at.values()] } : {};
}

/**
 * Neuroglancer names the added dimension of a source by its number when it writes a state, and an object's number-like keys come first when
 * it is read again: the dimensions would change places. This gives them names again, at the end, where they belong. In place.
 */
export function namePadding(source: unknown): void {
  for (const s of Array.isArray(source) ? source : [source]) {
    const t = (s as { transform?: { sourceRank?: unknown; inputDimensions?: Record<string, unknown> } } | undefined)?.transform;
    if (!t || typeof t.sourceRank !== 'number' || !t.inputDimensions) continue;
    const all = Object.entries(t.inputDimensions);
    const isNumber = ([k]: [string, unknown]) => /^\d+$/.test(k);
    if (all.some(isNumber))
      t.inputDimensions = Object.fromEntries([
        ...all.filter((e) => !isNumber(e)),
        ...all.filter(isNumber).map(([k, d]) => [`${PAD}${k}`, d] as [string, unknown]),
      ]);
  }
}

/** The levels of an opened image: those of the file for one OME-Zarr, else halved in the plane (planeLevels). */
export function imageLevels(v: Pick<VolumeInfo, 'zarr' | 'voxel' | 'size'>): VolumeLevel[] {
  if (v.zarr?.length !== 1) return planeLevels(v.size, v.voxel);
  return v.zarr[0]!.levels.map((L) => ({ ...L, sp: L.factor.map((f, a) => f * (v.voxel[a] ?? 1)) as [number, number, number] }));
}

/** the ids of the Zarrs a layer source reads, in order; null when any of its sources is something else */
export function zarrIdsOf(source: unknown): string[] | null {
  const list = Array.isArray(source) ? source : [source];
  const ids = list.map((s) => {
    const url = typeof s === 'string' ? s : (s as { url?: unknown } | null | undefined)?.url;
    // from the start, so that a long address is read once (#548)
    return typeof url === 'string' ? zarrIdOf(url.replace(/^([^|]*)\|.*$/, '$1')) : null;
  });
  return ids.length && ids.every((x) => x !== null) ? (ids as string[]) : null;
}
/** which image beside the first one a layer source reads, or -1 */
export const besideOf = (source: unknown, v: Pick<VolumeInfo, 'beside'> | null | undefined): number =>
  (v?.beside ?? []).findIndex((b) => readsImage(source, { zarr: [b.zarr] }));
/** whether a layer source reads exactly the Zarrs of this image */
export const readsImage = (source: unknown, v: Pick<VolumeInfo, 'zarr'> | null | undefined): boolean =>
  !!v?.zarr?.length && zarrIdsOf(source)?.join() === v.zarr.map((p) => p.zarr).join();
