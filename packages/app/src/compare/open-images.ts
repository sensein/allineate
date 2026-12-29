// The images that are open now, however they are shown (issue #654): laid on each other, or one after the other in a stack, of which some stand
// side by side. "Align two images", the tool in Run, and the names in the views take them from here, so that they offer the same ones. And how
// two of them are opened on each other, and how the fit found there comes back. Pure.
import {
  compose,
  fitByHand,
  inverse,
  layByHand,
  type Affine,
  type BesideImage,
  type HandAlign,
  type PlaneInfo,
  type VolumeInfo,
} from '@allineate/core';
import type { Facts } from '../facts.js';
import { placedOf, specOf, type SpecAsset } from '../image-spec.js';
import { besideLayers, namesOf } from '../layer-list.js';
import { apply, compose as after, fitPoints, lay, poseOf, stackImages, withAligns, type Pose, type XY } from './align.js';
import { handOf } from './auto-align.js';
import { sameSection, tellApart, type Placed } from './together.js';

/** what an image of a stack is called beside the others of its section: its stain, and what tells it from another one with the same stain */
function stainOf(planes: readonly PlaneInfo[], placed: readonly Placed[], i: number): string {
  const p = planes[i];
  const twins = sameSection(placed, i).filter((k) => planes[k]?.contrast === p?.contrast);
  const file = p?.name ?? `Image ${i + 1}`;
  if (!p?.contrast) return file;
  const names = twins.map((k) => planes[k]?.name ?? '');
  return twins.length > 1 ? `${p.contrast} (${tellApart(file, names) || file})` : p.contrast;
}
/** the name of an image of a stack, as its view has it */
export function planeName(planes: readonly PlaneInfo[], placed: readonly Placed[], i: number): string {
  const p = planes[i];
  // without a stain, the file tells the images of a section apart
  const what = p?.contrast || sameSection(placed, i).length > 1 ? stainOf(planes, placed, i) : '';
  const who = new Set(placed.map((q) => q.subject)).size > 1 ? placed[i]?.subject : undefined;
  const parts = [who ?? '', p?.section !== undefined ? `Section ${p.section}` : '', what].filter(Boolean);
  return parts.length ? parts.join(' · ') : (p?.name ?? `Image ${i + 1}`);
}

export interface OpenImage {
  /** its place among the open images, from 0 */
  key: number;
  name: string;
}
export interface OpenImages {
  /** `on`: laid on each other; `stack`: one after the other */
  shown: 'on' | 'stack' | 'one';
  images: OpenImage[];
  /** why none of them can be aligned, by software and by hand; '' when they can */
  software: string;
  hand: string;
}
export const ALONE = 'It needs two images that are open together. Tick two of them under Open.';
export const SLAB =
  'The stains, the MRI, and the photo of a slab lie where the dataset puts them, and cannot be aligned here yet. ' +
  'Two images that can be aligned are chosen under Open.';
/** `v`: the opened image; null: a slab of DANDI 000108, or nothing */
export function openImages(v: VolumeInfo | null, slab = false): OpenImages {
  const no = (why: string): OpenImages => ({ shown: 'one', images: [], software: why, hand: why });
  if (!v) return no(slab ? SLAB : ALONE);
  if (v.beside?.length) {
    const all = besideLayers(v);
    const names = namesOf(v, all);
    // an image with channels of its own has several layers: the first one names it
    const first = all.flatMap((q, k) => (k === 0 || q.beside !== undefined ? [k] : []));
    return { shown: 'on', images: first.map((k, key) => ({ key, name: names[k]! })), software: '', hand: '' };
  }
  if (v.shape !== 'sections' || v.size[0] < 2) return no(ALONE);
  const planes = v.planes ?? [];
  const placed = placedOf(v);
  const images = Array.from({ length: v.size[0] }, (_, key) => ({ key, name: planeName(planes, placed, key) }));
  const zarr = !!v.zarr && v.files.length === v.size[0] && v.files.every((f) => f.dandi);
  return {
    shown: 'stack',
    images,
    software: zarr ? '' : 'Only OME-Zarr images of the archive can be aligned by software. These can be aligned by hand.',
    hand: '',
  };
}
/** what is chosen to begin with: `seen` are the images in the views, the first one stays */
export function firstTwo(o: OpenImages, seen: readonly number[] = []): { stays: number; moves: number } {
  const [a = 0, b] = [...new Set(seen)].filter((k) => k < o.images.length);
  return { stays: a, moves: b ?? (a + 1 < o.images.length ? a + 1 : Math.max(0, a - 1)) };
}
/** which of the images beside the first one is laid when `moves` goes to `stays` in the view as it is; null: the two are opened for it */
export const inPlace = (o: OpenImages, stays: number, moves: number): number | null => (o.shown === 'on' && stays === 0 ? moves - 1 : null);
/** the files of the two, the one that stays first */
export function twoOf(v: VolumeInfo, stays: number, moves: number): { assets: SpecAsset[]; facts: Facts[] } {
  const spec = specOf(v);
  const files = v.options.reverse ? [...spec.files].reverse() : spec.files;
  const all = (v.beside?.length ? [spec.files[0]!, ...spec.beside!] : files) as SpecAsset[];
  const facts = (k: number): Facts => {
    const { section, contrast, position, from } = (v.beside?.length && k ? undefined : v.planes?.[v.beside?.length ? 0 : k]) ?? {};
    return { section, contrast, position, from };
  };
  return { assets: [all[stays]!, all[moves]!], facts: [facts(stays), facts(moves)] };
}

const SAME: Affine = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]]; // prettier-ignore
/** a distance in um, for a person */
const far = (um: number) => (um >= 1000 ? `${+(um / 1000).toPrecision(2)} mm` : `${Math.round(um)} µm`);
/**
 * The fit found while the two were open on each other, in the images as they were open before. `b`: the image that moved, laid on the one that
 * stayed. A stack turns, moves, and sizes an image as a whole: what is lost by that is said. Images laid on each other keep all of it.
 */
export function broughtBack(
  v: VolumeInfo,
  stays: number,
  moves: number,
  b: Pick<BesideImage, 'matrix' | 'hand'>,
): { info: VolumeInfo; say: string } | string {
  const by = b.hand?.by;
  if (v.beside?.length) {
    const at = (k: number) => (k ? v.beside![k - 1]!.matrix : SAME);
    // the first image is the one that the view counts in: where it moved, the other one goes the other way
    const [k, matrix] = moves ? [moves, compose(at(stays), b.matrix)] : [stays, inverse(b.matrix)];
    if (!matrix) return 'The fit has no way back.';
    const own = v.beside[k - 1]!;
    const hand: HandAlign = handOf(matrix, own.size, by);
    if (typeof fitByHand(hand, own, v) === 'string') return 'The fit does not hold for these images.';
    const laid = layByHand(own, hand, v);
    return typeof laid === 'string' ? laid : { info: { ...v, beside: v.beside.map((q, i) => (i === k - 1 ? laid : q)) }, say: '' };
  }
  const images = stackImages(v);
  const planes: readonly PlaneInfo[] = v.planes ?? images.map(() => ({}));
  const [m, im] = [b.matrix, images[moves]!];
  const flat: Pose = { a: m[2]![2]!, b: m[1]![2]!, c: m[2]![1]!, d: m[1]![1]!, x: m[2]![3]!, y: m[1]![3]! };
  const aligns = images.map((_, i) => planes[i]?.align);
  const pose = after(poseOf(images[stays]!, aligns[stays]), flat);
  const corners: XY[] = [[0, 0], [im.w, 0], [0, im.h], [im.w, im.h]]; // prettier-ignore
  const to = corners.map((q) => apply(pose, q));
  const f = fitPoints(im, corners, to, { mirror: pose.a * pose.d - pose.b * pose.c < 0, scale: true });
  if (!f) return 'The fit has no way back.';
  const next = lay(images, aligns, moves, stays, f.pose, by === 'software' ? 'software' : 'hand');
  const [w, h] = [Math.hypot(pose.a, pose.b) * im.w, Math.hypot(pose.c, pose.d) * im.h];
  // less than a thousandth of the image: nobody sees it
  const say =
    f.worst > 0.001 * Math.max(w, h)
      ? `Here an image is turned, moved, and sized as a whole. On each other it was also stretched in one direction: its corners differ by up to ${
          im.sized ? far(f.worst) : `${Math.round(f.worst)} pixels`
        }.`
      : '';
  return { info: { ...v, planes: withAligns(planes, next) }, say };
}
/** where "Back" leads, in words */
export const backTo = (o: OpenImages, views: number): string =>
  o.shown === 'on' ? `Back to all ${o.images.length} images` : views > 1 ? 'Back to side by side' : 'Back to the stack';
