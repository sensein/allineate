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
/** Another image of the piece, for a view of its own. `open` reads its description, when a view first shows it. */
export function imageBeside(own: PieceImage, other: PieceImage, on: VolumeInfo, meaning: string, open: () => Promise<VolumeInfo>): Beside {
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
      const { layers } = fileNgState(info, '', { width: 800, height: 800 }, null) as unknown as { layers: LayerSpec[] };
      return {
        ...layers[0]!,
        source: besideSource({ zarr: info.zarr[0]!, voxel: info.voxel, matrix: onImage(own, other, on, info) }, on),
      } as LayerSpec;
    },
  };
  return beside;
}
