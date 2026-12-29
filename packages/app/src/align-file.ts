// An alignment that a person made (issue #242), as a file: the transform from the coordinate system of one image to that of the other, written
// as OME-Zarr 0.6 writes it, and what it was made from. For the person to keep, or to put into the metadata of the image. Pure.
import { applied, fitByHand, inverse, type Affine, type BesideImage, type FileRef, type VolumeInfo } from '@allineate/core';

type Image = Pick<VolumeInfo, 'name' | 'size' | 'voxel' | 'system'>;
const flat = (v: Image) => v.size[0] === 1;
/** from the voxels of an image to its own system: as the file states it, else the size of its voxels, the first of them centered at 0 */
const systemOf = (v: Image): { space: string; matrix: Affine } =>
  v.system ?? {
    space: 'voxels',
    matrix: [0, 1, 2].map((k) => {
      const u = v.voxel[k] ?? 1;
      return [0, 1, 2, 3].map((j) => (j === k ? u : j === 3 ? -u / 2 : 0));
    }),
  };
const source = (f: FileRef) => ({
  file: f.dandi?.path ?? f.name,
  ...(f.dandi ? { dandiset: f.dandi.dandiset, version: f.dandi.version, asset: f.dandi.asset } : {}),
  ...(f.digest ? { digest: f.digest } : {}),
});

/** The file for image `i` beside the first one; null when nobody aligned it. */
export function alignFile(
  v: Pick<VolumeInfo, 'name' | 'size' | 'voxel' | 'system' | 'files' | 'beside'>,
  i: number,
): Record<string, unknown> | null {
  const b: BesideImage | undefined = v.beside?.[i];
  if (!b?.hand) return null;
  const fit = fitByHand(b.hand, b, v);
  const [own, first] = [systemOf(b), systemOf(v)];
  const back = inverse(own.matrix);
  if (typeof fit === 'string' || !back) return null;
  const through = (p: readonly number[]) => applied(first.matrix, applied(b.matrix, applied(back, p)));
  // the axes of each side: a slide has two. Its plane is where the marks were made
  const [from, to] = [flat(b) ? [1, 2] : [0, 1, 2], flat(b) && flat(v) ? [1, 2] : [0, 1, 2]];
  const middle = flat(b) ? applied(own.matrix, [0.5, 0, 0])[0] : 0;
  const zero = through([middle, 0, 0]);
  const at = from.map((k) => through([0, 1, 2].map((j) => (j === k ? 1 : 0) + (j === 0 ? middle : 0))));
  const affine = to.map((r) => [...at.map((p) => p[r]! - zero[r]!), zero[r]!]);
  const known = (x: Image) => x.voxel[1] !== null && x.voxel[2] !== null;
  const system = (x: Image, name: string, axes: readonly number[]) => ({
    name,
    axes: axes.map((k) => ({ name: 'zyx'[k]!, type: 'space', ...(known(x) ? { unit: 'micrometer' } : {}) })),
  });
  const auto = b.hand.by === 'software';
  const [a, c] = [
    { path: b.name, name: own.space },
    { path: v.name, name: first.space },
  ];
  return {
    ome: {
      version: '0.6',
      coordinateSystems: [
        { path: a.path, ...system(b, a.name, from) },
        { path: c.path, ...system(v, c.name, to) },
      ],
      coordinateTransformations: [{ type: 'affine', name: auto ? 'fitted by software' : 'aligned by hand', input: a, output: c, affine }],
    },
    allineate: {
      note:
        (auto
          ? 'Fitted by software, not checked. Method of FireANTs (Jena, Chaudhari, Gee, Nat Commun 2026, doi 10.1038/s41467-026-72508-3), affine in ' +
            'one plane. The points are the corners of the image. '
          : 'Aligned by hand from pairs of places. Nobody else checked it. ') +
        'Lengths are in micrometers where a unit is given, ' +
        'also when the file of an image states its coordinate system in another unit. ' +
        'Places are z, y, x in voxels; voxel 0 covers 0 to 1.',
      images: { input: source(b.file), output: source(v.files[0]!) },
      fit: { rigid: 'turned and moved', similar: 'turned, moved and stretched alike in all directions', affine: 'affine' }[b.hand.kind],
      ...(b.hand.mirror ? { mirrored: true } : {}),
      points: b.hand.points.map(([p, q], k) => ({ input: p, output: q, ...(auto ? {} : { off: +fit.off[k]!.toPrecision(4) }) })),
      // the corners fit by the way they were made: how far they are off says nothing
      ...(auto ? {} : { off: { rms: +fit.rms.toPrecision(4), unit: fit.um ? 'micrometer' : 'voxel', pairsBeyondNeeded: fit.spare } }),
    },
  };
}
