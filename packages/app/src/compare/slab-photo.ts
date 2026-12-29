// The photo of a section in the space of its slab (issue #306): packages/app/site/photo-places.json says where it lies (scripts/photo_places.py), this
// makes the layer and the words that go with it. The photo shows the cut face: one plane, drawn through the whole depth of the slab. Pure.
import { colorShader, grayShader, windowControl, type LayerSpec } from '@allineate/core';
import { isMisplaced, names, offText, sourceTransform, strayText, type Beside, type SlabGrid, type SlabPlaces } from './slab-mri.js';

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
  date?: string;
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
  /** as the page names it */
  id?: string;
  url: string;
  size: readonly number[];
  rgb: boolean;
}

const isTurned = (no: string | undefined) => /turned over/.test(no ?? '');
const FITS = { good: 'good', doubtful: 'doubtful', fail: 'failed' };
/**
 * The photo for the slab on screen, read when a view first shows it; or why there is none. `depth`: planes of the slab. `mri`: the places of
 * the MRI, when they could be read. They say which slabs seem to be another section, and how far the files put strips from their places.
 */
export function photoFor(
  p: PhotoPlaces,
  at: SlabGrid,
  depth: number,
  open: (asset: string) => Promise<OpenedPhoto>,
  mri?: SlabPlaces | null,
): Beside | { no: string } {
  const slab = p.slabs[`${at.sample} ${at.session}`];
  if (!slab) return { no: 'There is no photo of this slab.' };
  const { stains: all, page, like } = slab;
  const own = all[at.stain];
  // it lies mirrored against the other stains: their fit does not hold for it, at the corrected places either
  if (isTurned(own?.no)) return { no: `The photo cannot be shown for this image: ${own!.no}.` };
  if (!at.corrected && isMisplaced(own?.no)) {
    const also = page ? ' With “Strips where the files put them” off, they stand at their corrected places.' : '';
    return { no: `The photo cannot be shown for this image: ${own!.no}.${also}` };
  }
  if (at.corrected && !page)
    return { no: `The photo cannot be shown for this slab: ${own?.no ?? Object.values(all)[0]?.no ?? 'its place is not known'}.` };
  // the stains of an acquisition share a space: without a fit of its own, that of another stain holds
  const by = at.corrected ? page!.by : own?.slab_from_px_um ? at.stain : Object.keys(all).find((s) => all[s]!.slab_from_px_um);
  if (!by) return { no: `The photo cannot be shown for this slab: ${own?.no ?? Object.values(all)[0]!.no}.` };
  const placed = at.corrected ? page! : all[by]!;
  const { photo, slab_from_px_um: m } = placed;
  const same = photo === at.sample;
  // how well it fits the stain on screen, also where that one stands at the places of another one
  const [{ fit, off_mm: off }, of] = own?.off_mm && own.photo === photo ? [own, at.stain] : [placed, by];
  const turned = Object.keys(all).filter((s) => isTurned(all[s]!.no));
  const place = `${offText(off!, of, turned.length ? '' : by)}, found by software${by === at.stain ? '' : ` for ${by}`}, not checked`;
  // the MRI of such a slab is shown when a person asks for it, and so is the photo
  const inMri = mri?.slabs[`${at.sample} ${at.session}`];
  const warn = inMri && Object.values(inMri.stains).some((s) => s.slab_from_mri_um) ? inMri.warn : undefined;
  const [top, whole] = [at.off[0]! - at.sp[0]! / 2, depth * at.sp[0]!];
  const { asset, size } = p.photos[photo!]!;
  const beside: Beside = {
    role: 'photo',
    asset,
    text: [
      `Photo of ${same ? 'the cut face' : `section ${photo}, not confirmed to be this one`}: one plane, it does not follow the depth.`,
      `Fit: ${FITS[fit!]}, ${place}.`,
      ...(warn && same ? [`${warn} The lab has not confirmed this.`] : []),
      ...(like ? [`The photo of section ${like} is more like this slab.`] : []),
      ...(turned.length
        ? [`It does not fit ${names(turned)}, which ${turned.length > 1 ? 'seem' : 'seems'} to have been imaged turned over.`]
        : []),
      ...(at.corrected ? [] : strayText(placed.strips_elsewhere, inMri?.stains[at.stain]?.moved_mm)),
    ].join(' '),
    ...(same
      ? fit === 'fail'
        ? { ask: `The photo does not fit this slab well: ${place}.` }
        : warn
          ? { ask: `${warn} The photo numbered ${photo} fits this slab, so its number may be wrong too. The lab has not confirmed this.` }
          : {}
      : {
          ask:
            `The photo of section ${photo} fits this slab better than that of ${at.sample}, so the slab may show another section than ` +
            'its number says. The lab has not confirmed this.',
        }),
    async load(): Promise<LayerSpec> {
      const o = await open(asset);
      if (o.id)
        beside.drawOn = {
          src: { ids: [o.id], virtual: true, seams: false },
          from: `photo-places.json${p.date ? ` ${p.date}` : ''}`,
          pixels: true,
        };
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
        ...(o.rgb ? { shader: colorShader(false) } : { shader: grayShader(1), shaderControls: { value: windowControl([0, 255, 0, 255]) } }),
        opacity: 1,
        blend: 'default',
      } as unknown as LayerSpec;
    },
  };
  return beside;
}
