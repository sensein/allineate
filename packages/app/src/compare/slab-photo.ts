// The photo of a section in the space of its slab (issue #306): demo/photo-places.json says where it lies (scripts/photo_places.py), this
// makes the layer and the words that go with it. The photo shows the cut face: one plane, drawn through the whole depth of the slab. Pure.
import type { LayerSpec } from '@hwseg/core';
import { isMisplaced, sourceTransform, strips, type Beside, type SlabGrid } from './slab-mri.js';

type Row = readonly [number, number, number];
interface PlacedPhoto {
  /** the section whose photo it is */
  photo?: string;
  /** column and row of the upright photo -> um in x and y as the files of the slab state them */
  slab_from_px_um?: readonly [Row, Row];
  fit?: 'good' | 'doubtful' | 'fail';
  off_mm?: number;
  /** numbers of strips that the files put elsewhere */
  strips_elsewhere?: number[];
  no?: string;
}
export interface PhotoPlaces {
  /** `size`: columns and rows as a browser shows it, upright */
  photos: Record<string, { asset: string; size: readonly [number, number] }>;
  /** by sample and acquisition */
  slabs: Record<
    string,
    {
      stains: Record<string, PlacedPhoto>;
      /** with the strips at their corrected places, for all stains; `by`: the stain it was fitted for */
      page?: PlacedPhoto & { by: string };
      /** the section whose photo this slab is more like */
      like?: string;
    }
  >;
}
/** an opened photo: its address with voxels of 1 um, and what it holds */
export interface OpenedPhoto {
  url: string;
  size: readonly number[];
  rgb: boolean;
}

const FITS = { good: 'good', doubtful: 'doubtful', fail: 'failed' };
/** The photo for the slab on screen, read when a view first shows it; or why there is none. `depth`: planes of the slab. */
export function photoFor(
  p: PhotoPlaces,
  at: SlabGrid,
  depth: number,
  open: (asset: string) => Promise<OpenedPhoto>,
): Beside | { no: string } {
  const slab = p.slabs[`${at.sample} ${at.session}`];
  if (!slab) return { no: 'There is no photo of this slab.' };
  const { stains: all, page, like } = slab;
  const own = all[at.stain];
  if (!at.corrected && isMisplaced(own?.no))
    return {
      no: `The photo cannot be shown for this image: ${own!.no}.${page ? ' With even illumination on, they stand at their corrected places.' : ''}`,
    };
  if (at.corrected && !page)
    return { no: `The photo cannot be shown for this slab: ${own?.no ?? Object.values(all)[0]?.no ?? 'its place is not known'}.` };
  // the stains of an acquisition share a space: without a fit of its own, that of another stain holds
  const by = at.corrected ? page!.by : own?.slab_from_px_um ? at.stain : Object.keys(all).find((s) => all[s]!.slab_from_px_um);
  if (!by) return { no: `The photo cannot be shown for this slab: ${own?.no ?? Object.values(all)[0]!.no}.` };
  const { photo, slab_from_px_um: m, fit, off_mm: off, strips_elsewhere: out } = at.corrected ? page! : all[by]!;
  const same = photo === at.sample;
  const place = `${off} mm off, found by software${by === at.stain ? '' : ` for ${by}`}, not checked`;
  const [top, whole] = [at.off[0]! - at.sp[0]! / 2, depth * at.sp[0]!];
  const { asset, size } = p.photos[photo!]!;
  return {
    role: 'photo',
    text: [
      `Photo of ${same ? 'the cut face' : `section ${photo}, not confirmed to be this one`}: one plane, it does not follow the depth.`,
      `Fit: ${FITS[fit!]}, about ${place}.`,
      ...(like ? [`The photo of section ${like} is more like this slab.`] : []),
      ...(out?.length ? [strips(out)] : []),
    ].join(' '),
    ...(same
      ? fit === 'fail'
        ? { ask: `The photo does not fit this slab well: about ${place}.` }
        : {}
      : {
          ask:
            `The photo of section ${photo} fits this slab better than that of ${at.sample}, so the slab may show another section than ` +
            'its number says. The lab has not confirmed this.',
        }),
    async load(): Promise<LayerSpec> {
      const o = await open(asset);
      const [, rows, columns] = o.size;
      if (columns !== size[0] || rows !== size[1]) throw new Error('its size is not the one it was fitted with');
      const [a, b] = m!;
      const affine = [
        [a[0], a[1], 0, a[2]],
        [b[0], b[1], 0, b[2]],
        [0, 0, whole, top],
      ] as unknown as Parameters<typeof sourceTransform>[0];
      return {
        type: 'image',
        source: { url: o.url, transform: sourceTransform(affine, o.rgb ? 'xyzc' : 'xyz', { x: 0, y: 0, z: 0 }, at) },
        shader: o.rgb
          ? 'void main() { emitRGB(vec3(toNormalized(getDataValue(0)), toNormalized(getDataValue(1)), toNormalized(getDataValue(2)))); }'
          : 'void main() { emitGrayscale(toNormalized(getDataValue())); }',
        opacity: 1,
        blend: 'default',
      } as unknown as LayerSpec;
    },
  };
}
