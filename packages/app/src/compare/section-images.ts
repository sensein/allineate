// The images of one piece that have colors of their own, such as bright field and dark field of one section: the list of places
// (scripts/section_places.py) says how each lies on the first, and this lays another one on the image that is open. Pure.
import { besideSource, fileNgState, type LayerSpec, type VolumeInfo } from '@allineate/core';
import { apply, inverse, pieceOf, type Affine, type Beside, type SlabPlaces } from './slab-mri.js';

export interface PieceImage {
  /** as buttons and views have it: `BF`; `BF-run-1` where a piece has several */
  name: string;
  /** its file */
  image: string;
  /** um in the first image of the piece -> um in this one */
  from: Affine;
}
const SAME: Affine = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
];
/** all images of the piece that this file shows, and which one it is; null: it has one, or how they lie on each other is not known */
export function imagesOf(p: SlabPlaces, path: string): { sample: string; own: PieceImage; all: PieceImage[] } | null {
  const at = pieceOf(p, path);
  if (!at) return null;
  const all = Object.values(p.slabs[at.sample]!.stains).flatMap((s, i): PieceImage[] =>
    s.name && s.image && (s.from_first_um || !i) ? [{ name: s.name, image: s.image, from: s.from_first_um ?? SAME }] : [],
  );
  const own = all.find((q) => path.endsWith(`/${q.image}`));
  return own && all.length > 1 ? { sample: at.sample, own, all } : null;
}
/**
 * The section before or after this one that was stained in another way, as an image to lay on this one: both have a place in the reference,
 * and the way goes through there. Between the two planes the way is dropped. Null: there is none, or one of them has no place.
 */
export function neighborOf(p: SlabPlaces, sample: string): { sample: string; image: PieceImage; doubt: boolean } | null {
  const here = p.slabs[sample];
  const mine = here && Object.values(here.stains)[0]?.slab_from_mri_um;
  if (!here || here.order === undefined || !here.series || !mine) return null;
  for (const by of [-1, 1])
    for (const [key, s] of Object.entries(p.slabs)) {
      const [first, ...more] = Object.values(s.stains);
      if (s.order !== here.order + by || !s.series || s.series === here.series || !first?.image || !first.slab_from_mri_um || more.length)
        continue;
      const back = inverse(mine);
      const at = (x: number, y: number) => apply(first.slab_from_mri_um!, apply(back, [x, y, 0]));
      const [o, x, y] = [at(0, 0), at(1, 0), at(0, 1)];
      const row = (k: 0 | 1) => [x[k]! - o[k]!, y[k]! - o[k]!, 0, o[k]!] as const;
      const from = [[...row(0)], [...row(1)], [0, 0, 1, 0]] as unknown as Affine;
      return { sample: key, image: { name: s.series, image: first.image, from }, doubt: !!(here.doubt || s.doubt) };
    }
  return null;
}
/** ... and what the view says about it */
export function neighborBeside(
  own: PieceImage,
  near: NonNullable<ReturnType<typeof neighborOf>>,
  on: VolumeInfo,
  piece: string,
  open: () => Promise<VolumeInfo>,
): Beside {
  // the same object: what its file says comes into it later
  return Object.assign(imageBeside(own, near.image, on, '', open, `${piece}-places.json, both ${piece}s fitted to the template`), {
    apart: true as const,
    text:
      `The ${piece} beside this one, ${near.sample}. Approximate: both were fitted to the template by software, not checked.` +
      (near.doubt ? ` The order of these ${piece}s is in question.` : ''),
    trust: `Another ${piece} of the brain, so no cell is in both. It lies here by its place in the template and that of this ${piece}.`,
  });
}
type Grid = Pick<VolumeInfo, 'voxel'>;
const size = (v: Grid) => [2, 1, 0].map((i) => v.voxel[i] ?? 1); // x, y, z
/** a place in `a` (x, y, z, in its voxels as the viewer counts them) -> the same tissue in `b` */
export function sameTissue(a: PieceImage, b: PieceImage, on: Grid, to: Grid, at: readonly number[]): number[] {
  const [s, t] = [size(on), size(to)];
  const um = apply(inverse(a.from), [(at[0]! - 0.5) * s[0]!, (at[1]! - 0.5) * s[1]!, 0]);
  const p = apply(b.from, um);
  return [p[0]! / t[0]! + 0.5, p[1]! / t[1]! + 0.5, at[2]!];
}
/** the matrix that besideSource takes: voxels of `b` -> voxels of `a`, both z, y, x */
export function onImage(a: PieceImage, b: PieceImage, on: Grid, from: Grid): Affine {
  const p = (x: number, y: number) => sameTissue(b, a, from, on, [x, y, 0]);
  const [o, x, y] = [p(0, 0), p(1, 0), p(0, 1)];
  const row = (k: number) => [0, y[k]! - o[k]!, x[k]! - o[k]!, o[k]!] as const;
  return [[1, 0, 0, 0], [...row(1)], [...row(0)]] as unknown as Affine;
}
/**
 * What the page needs so that a person can draw on another image of the piece: shapes are in its own voxels, in a label document of its own
 * (issue #461). Null: a pixel size is not known, so the matrices of the files do not say where it lies.
 */
function drawOnImage(own: PieceImage, other: PieceImage, on: VolumeInfo, info: VolumeInfo, by: string): Beside['drawOn'] | null {
  const [to, from] = [on.voxel, info.voxel];
  if (!to[1] || !to[2] || !from[1] || !from[2]) return null;
  const [, y, x] = onImage(own, other, on, info);
  // as Neuroglancer takes it: the columns multiply lengths, and the last one counts voxels of the first image
  const row = (r: Affine[number], um: number) => [(r[2] * um) / from[2]!, (r[1] * um) / from[1]!, 0, r[3]];
  const dim = (v: number | null): [number, string] => (v === null ? [1, ''] : [v * 1e-6, 'm']);
  return {
    src: { ids: [info.id], virtual: true, seams: false },
    from: by,
    own: own.name,
    file: info,
    transform: {
      outputDimensions: { x: dim(to[2]), y: dim(to[1]), z: dim(to[0]) },
      matrix: [row(x!, to[2]), row(y!, to[1]), [0, 0, 1, 0]],
    },
  };
}
/** Another image of the piece, for a view of its own. `open` reads its description, when a view first shows it. */
export function imageBeside(
  own: PieceImage,
  other: PieceImage,
  on: VolumeInfo,
  meaning: string,
  open: () => Promise<VolumeInfo>,
  by = 'the matrices in the files', // what says where it lies, in the record of a shape
): Beside {
  const beside: Beside = {
    role: `image:${other.name}`,
    name: other.name,
    text: '',
    trust:
      `${other.name}${meaning ? ` (${meaning})` : ''} lies on ${own.name} by the matrices in the files. ` +
      'The same tissue is at the same place, as far as these are right. Nobody has checked every place.',
    load: async () => {
      const info = await open();
      if (info.zarr?.length !== 1) throw new Error('its file is not an OME-Zarr');
      beside.file = info;
      const drawOn = drawOnImage(own, other, on, info, by);
      if (drawOn) beside.drawOn = drawOn;
      const { layers } = fileNgState(info, '', { width: 800, height: 800 }, null) as unknown as { layers: LayerSpec[] };
      return {
        ...layers[0]!,
        source: besideSource({ zarr: info.zarr[0]!, voxel: info.voxel, matrix: onImage(own, other, on, info) }, on),
      } as LayerSpec;
    },
  };
  return beside;
}
