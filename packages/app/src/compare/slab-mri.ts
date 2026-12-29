// The MRI of the same brain in the space of a slab (issue #306): packages/app/site/slab-places.json says where it lies (scripts/slab_places.py), this
// makes the layer that Neuroglancer cuts in the plane of the slab, and the words that go with it. Pure.
import { grayShader, windowControl, type LayerSpec } from '@allineate/core';
import type { Role } from './view-set.js';

type Row = [number, number, number, number];
/** a matrix 3 x 4: um in the MRI (x, y, z) -> um as the files of the slab state them */
export type Affine = [Row, Row, Row];
export const apply = (m: Affine, p: readonly number[]) => m.map((r) => r[0] * p[0]! + r[1] * p[1]! + r[2] * p[2]! + r[3]);
export function inverse(m: Affine): Affine {
  const [a, b, c] = m;
  const cross = (u: readonly number[], v: readonly number[]) => [
    u[1]! * v[2]! - u[2]! * v[1]!,
    u[2]! * v[0]! - u[0]! * v[2]!,
    u[0]! * v[1]! - u[1]! * v[0]!,
  ];
  const [p, q, r] = [cross(b, c), cross(c, a), cross(a, b)];
  const det = a[0] * p[0]! + a[1] * p[1]! + a[2] * p[2]!;
  return [0, 1, 2].map((i) => {
    const l = [p[i]! / det, q[i]! / det, r[i]! / det] as const;
    return [...l, -(l[0] * a[3] + l[1] * b[3] + l[2] * c[3])];
  }) as unknown as Affine;
}
interface Placed {
  slab_from_mri_um?: Affine;
  off_mm?: number | null;
  /** the voxel height that its files state, um */
  voxel_height_um?: number;
  /** numbers of strips that the files put elsewhere */
  strips_elsewhere?: number[];
  /** strips that the files put more than 0.24 mm (two voxels of the MRI, MOVED_UM) from their corrected place: number, mm */
  moved_mm?: [number, number][];
  /** why there is no matrix */
  no?: string;
}
/** the slab with its strips at the corrected places: all stains stand where `by` is stated, the whole moved down the page */
interface Shifted {
  by: string;
  down_um?: number;
}
export interface SlabPlaces {
  mri: {
    name: string;
    url: string;
    axes: string;
    origin_um: Record<'x' | 'y' | 'z', number>;
    range: [number, number];
    /** its finest level, z, y, x: with these, shapes can be drawn on it */
    shape?: [number, number, number];
    voxel_um?: [number, number, number];
    dandiset?: string;
  };
  /** by sample and acquisition */
  slabs: Record<string, { stains: Record<string, Placed>; page?: Shifted; warn?: string; doubt?: string }>;
}
/** the slab on screen: um per voxel and um of its first voxel, both z, y, x as the shell has them */
export interface SlabGrid {
  sample: string;
  session: string;
  stain: string;
  sp: readonly number[];
  off: readonly number[];
  /** the strips are on screen at their corrected places (docs/models/STRIPS.md), not where the files state them */
  corrected?: boolean;
}
/** A picture that the views cut at an angle to its own axes: where it lies, and the grid of its finest level (as a label document has it) */
export interface CutImage {
  /** x, y and z of the view, in its voxels = the rows times (x, y, z in um of the picture, 1) */
  rows: Affine;
  dims: Record<string, [number, string]>;
  volume: { shape: number[]; voxel_size_um: number[]; origin_um: number[]; level: 0; dandiset?: string; asset: string };
}
/** A picture that stands beside the stains in a view of its own. */
export interface Beside {
  role: Role;
  /** what stands over the view; left out: what the role says */
  name?: string;
  /** without a name: the views give it one */
  layer?: LayerSpec;
  /** without a layer: makes it when a view first shows the picture */
  load?: () => Promise<LayerSpec>;
  /** of a photo: its file in the archive */
  asset?: string;
  /** what the page reads it from, once it is open here: then a person can draw on it. `from`: what says where it lies. `pixels`: its size is not known, its
   *  voxels of 1 um stand for pixels */
  drawOn?: { src: { ids: string[]; virtual: boolean; seams: boolean }; from: string; pixels?: boolean; cut?: CutImage };
  /** how much of it has come (0 to 1), while it loads */
  part?: () => number | undefined;
  /** what it is and how sure its place is */
  text: string;
  /** how far to trust its place: in the menu of its view */
  trust?: string;
  /** it could not be opened; `text` says why */
  lost?: boolean;
  /** what a person has to know before it is shown */
  ask?: string;
}

/**
 * The transform of a source with these axes, as Neuroglancer takes it. It replaces what the file says, except for the voxel size: the
 * columns multiply lengths, and the last one counts output voxels. A whole number is the middle of a voxel in the file and the edge of one
 * in the viewer (half a voxel). `slabFromFile`: um as the file states them -> um of the slab.
 */
export function sourceTransform(
  slabFromFile: Affine,
  axes: string,
  origin: Record<'x' | 'y' | 'z', number>,
  grid: Pick<SlabGrid, 'sp' | 'off'>,
): { outputDimensions: Record<string, [number, string]>; matrix: number[][] } {
  const [sp, off] = [[...grid.sp].reverse(), [...grid.off].reverse()]; // x, y, z
  const others = [...axes].filter((a) => !'xyz'.includes(a));
  const o = [origin.x, origin.y, origin.z];
  const matrix = slabFromFile.map((r, i) => {
    const start = r[0] * o[0]! + r[1] * o[1]! + r[2] * o[2]! + r[3] - off[i]!;
    return [...[...axes].map((a) => ('xyz'.includes(a) ? r['xyz'.indexOf(a)]! : 0)), start / sp[i]! + 0.5];
  });
  for (const a of others) matrix.push([...[...axes].map((b) => Number(a === b)), 0]);
  const um = (i: number): [number, string] => [sp[i]! * 1e-6, 'm'];
  return {
    outputDimensions: { x: um(0), y: um(1), z: um(2), ...Object.fromEntries(others.map((a) => [`${a}^`, [1, a === 't' ? 's' : '']])) },
    matrix,
  };
}

export const names = (l: readonly (string | number)[]) =>
  l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : String(l[0] ?? '');
/** strips that the files put elsewhere, in words */
const strips = (n: readonly number[]): string => (n.length > 1 ? `Strips ${names(n)} lie elsewhere.` : `Strip ${n[0]} lies elsewhere.`);
/** What to say of strips that the files put elsewhere than the corrected places have them, with the size of the shift. */
function misplacedBy(moved: readonly [number, number][]) {
  const mm = moved.map((q) => q[1]);
  const [least, most] = [Math.min(...mm), Math.max(...mm)];
  const size = least === most ? `${most}` : `${least} to ${most}`;
  const [where, they] =
    moved.length > 1
      ? ['at wrong places', 'they stand at their corrected places']
      : ['at a wrong place', 'it stands at its corrected place'];
  const which = `strip${moved.length > 1 ? 's' : ''} ${names(moved.map((q) => q[0]))}`;
  return `The files put ${which} ${where}, ${size} mm off. With “Strips where the files put them” off, ${they}.`;
}
/** What to say of the strips of a stain at the places of the files: `out` lie elsewhere, and of `moved` it is known how far. */
export const strayText = (out: readonly number[] = [], moved: readonly [number, number][] = []): string[] => {
  const away = out.filter((n) => !moved.some((q) => q[0] === n));
  return [...(away.length ? [strips(away)] : []), ...(moved.length ? [misplacedBy(moved)] : [])];
};
/**
 * How far to trust the place, in the menu of the view; measured for #313 on slabs 64, 69, 110 and 162 at the
 * corrected places. The slab's own number comes first: some are far worse (104 LEC, 5.1 mm).
 */
const trust = (stain: string, off?: number | null) =>
  'The MRI was placed automatically. ' +
  (off
    ? `For ${stain} of this slab the error is about ${off} mm. That number counts here. `
    : `For ${stain} of this slab the error is not known. `) +
  'In four slabs checked at the corrected places, half of the outline lies within 0.7 to 1.9 mm of the MRI, and some places are off by more than 4 mm.';
/**
 * Which fit places a slab: `by`, and how far it is moved `down` the page. At the corrected places all stains stand where one of them does.
 * At the places of the files it is the stain's own fit, or that of another one, since all stains of an acquisition share the space of
 * their files. Null: no fit tells where this stain lies.
 */
function fitted(p: SlabPlaces, at: Pick<SlabGrid, 'sample' | 'session' | 'stain' | 'corrected'>): { by: string; place: Affine } | null {
  const slab = p.slabs[`${at.sample} ${at.session}`];
  if (!slab || (at.corrected && !slab.page)) return null;
  const { stains, page } = slab;
  const fixed = at.corrected ? page : undefined;
  if (!fixed && isMisplaced(stains[at.stain]?.no)) return null;
  const by = fixed?.by ?? (stains[at.stain]?.slab_from_mri_um ? at.stain : Object.keys(stains).find((s) => stains[s]!.slab_from_mri_um));
  const m = by && stains[by]?.slab_from_mri_um;
  if (!by || !m) return null;
  const down = fixed?.down_um ?? 0;
  return { by, place: m.map((r, i) => (i === 1 ? [r[0], r[1], r[2], r[3] + down] : r)) as unknown as Affine };
}
/** the error of the stain `of`, which stands where `by` was fitted */
export const offText = (off: number, of: string, by: string) => `about ${off} mm off${of === by ? '' : ` in ${of}`}`;
export const isMisplaced = (no: string | undefined) => /wrong places/.test(no ?? '');
/**
 * How coarse the MRI may be, in voxels per pixel of the screen (issue #473). Neuroglancer compares them in all three directions, also in
 * depth, where nothing is seen, and there the fits stretch the MRI by a few percent. At 1 it therefore read the finest level for a whole
 * slab on a laptop, 120 of 167 MB. Zoomed in, the finest level comes as before.
 */
const MRI_SCALE = 1.5;
/** The fit counts in the voxel size of the files: at their places, a slab that is drawn with another one does not fit. */
const otherSize = (at: SlabGrid, high?: number | null) => !at.corrected && !!high && Math.abs(at.sp[1]! / high - 1) > 0.05;
export function placeOf(p: SlabPlaces, at: SlabGrid): Affine | null {
  const fit = fitted(p, at);
  return fit && !otherSize(at, p.slabs[`${at.sample} ${at.session}`]!.stains[fit.by]!.voxel_height_um) ? fit.place : null;
}

/** what the page needs so that a person can draw on the MRI: null when it is not in the archive, or its grid is not known */
function drawOnMri(p: SlabPlaces, place: Affine, by: string, at: SlabGrid): Beside['drawOn'] | null {
  const { url, origin_um: o, shape, voxel_um: size, dandiset } = p.mri;
  const id = /\/zarr\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\//.exec(url)?.[1];
  if (!id || !shape || !size) return null;
  const { outputDimensions: dims, matrix } = sourceTransform(place, 'xyz', { x: 0, y: 0, z: 0 }, at);
  const rows = matrix.map((r, i) => [...r.slice(0, 3).map((v) => v / at.sp[2 - i]!), r[3]]) as unknown as Affine;
  const volume = {
    shape,
    voxel_size_um: size,
    origin_um: [o.z, o.y, o.x],
    level: 0 as const,
    ...(dandiset ? { dandiset } : {}),
    asset: id,
  };
  const from = `slab-places.json, ${by}${at.corrected ? ', corrected places' : ''}`;
  return { src: { ids: [id], virtual: false, seams: false }, from, cut: { rows, dims, volume } };
}

/** whether a fit tells where this stain of the slab lies */
export const isPlaced = (p: SlabPlaces, at: Pick<SlabGrid, 'sample' | 'session' | 'stain' | 'corrected'>): boolean => !!fitted(p, at);

/** The MRI for the slab on screen; or why there is none (`no`, to say when a person asks for it). Null: nothing is known of this slab. */
export function mriFor(p: SlabPlaces, at: SlabGrid): Beside | { no: string } | null {
  const slab = p.slabs[`${at.sample} ${at.session}`];
  if (!slab) return null;
  const { stains, page, warn, doubt } = slab;
  const own = stains[at.stain];
  const fixed = at.corrected ? page : undefined; // all stains then stand at the places of one of them
  const misplaced = Object.keys(stains).filter((s) => isMisplaced(stains[s]!.no));
  if (own?.no && !fixed && misplaced.includes(at.stain))
    return {
      no:
        `The MRI cannot be shown for this image: ${own.no}.` +
        (page && !at.corrected
          ? ' With “Strips where the files put them” off, they stand at their corrected places and fit the MRI much better.'
          : ''),
    };
  if (at.corrected && !page)
    return {
      no: warn
        ? `${warn} Its place in the MRI is not known.`
        : 'The MRI cannot be shown at the corrected places of the strips. With “Strips where the files put them” on, it is shown there.',
    };
  const fit = fitted(p, at);
  const by = fit?.by;
  if (!fit || !by) {
    const why = own?.no ?? Object.values(stains)[0]?.no ?? 'its place is not known';
    return { no: warn ? `${warn} Its place in the MRI is not known.` : `The MRI cannot be shown for this slab: ${why}.` };
  }
  const { strips_elsewhere: out, voxel_height_um: high } = stains[by]!;
  if (otherSize(at, high))
    return {
      no: `The MRI cannot be shown for this image: its voxels are drawn ${+at.sp[1]!.toFixed(3)} µm high, and the fit has ${high} µm.`,
    };
  // the error of the stain on screen, also where it stands at the places of another one
  const [off, of] = own?.off_mm ? [own.off_mm, at.stain] : [stains[by]!.off_mm, by];
  const error = off ? offText(off, of, by) : 'error not known';
  const beside = fixed ? [] : misplaced.filter((s) => s !== at.stain);
  const text = [
    'MRI, cut in this plane.',
    `Approximate: fitted by software${by === at.stain ? '' : ` for ${by}`}, ${error}, not checked.`,
    ...(warn ? [`${warn} The lab has not confirmed this.`] : []),
    ...(doubt ? [`This slab ${doubt}.`] : []),
    ...(fixed ? [] : strayText(out, own?.moved_mm)),
    ...(beside.length
      ? [`The files put the strips of ${names(beside)} at wrong places: ${beside.length > 1 ? 'they do' : 'it does'} not fit the MRI.`]
      : []),
  ].join(' ');
  const [lo, hi] = p.mri.range as readonly [number, number];
  const drawOn = drawOnMri(p, fit.place, by, at);
  return {
    role: 'mri',
    layer: {
      type: 'image',
      source: { url: p.mri.url, transform: sourceTransform(fit.place, p.mri.axes, p.mri.origin_um, at) },
      // the brightest tissue lies far above the range it opens with, next to the coil: the sliders reach it
      shader: grayShader(1),
      shaderControls: { value: windowControl([lo, hi, Math.min(0, lo), lo + 4 * (hi - lo)]) },
      opacity: 1,
      blend: 'default',
      crossSectionRenderScale: MRI_SCALE,
    } as unknown as LayerSpec,
    ...(drawOn ? { drawOn } : {}),
    text,
    trust: trust(of, off),
    ...(warn ? { ask: `${warn} The MRI is cut where the tissue fits. The lab has not confirmed this.` } : {}),
  };
}
