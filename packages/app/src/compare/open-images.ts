// The images that are open now, however they are shown (issue #654): laid on each other, or one after the other in a stack, of which some stand
// side by side. "Align two images", the tool in Run, and the names in the views take them from here, so that they offer the same ones. And how
// two of them are opened on each other, and how the fit found there comes back. Pure.
import {
  apartName,
  applied,
  besideName,
  colorDisplay,
  colorSetOf,
  compose,
  groupOf,
  inverse,
  isColorShader,
  isColorStack,
  isGrayShader,
  layByHand,
  withColorDisplay,
  type Affine,
  type BesideImage,
  type ColorDisplay,
  type HandAlign,
  type LayerSpec,
  type PlaneInfo,
  type VolumeInfo,
} from '@allineate/core';
import type { Facts } from '../facts.js';
import { placedOf, specOf, type SpecAsset } from '../image-spec.js';
import { besideLayers, namesOf } from '../layer-list.js';
import { compose as after, invert, lay, letGo, poseOf, stackImages, withAligns, type Pose } from './align.js';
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
/** the files of these images, in this order: of two that are aligned, the one that stays first */
export function twoOf(v: VolumeInfo, ...keys: number[]): { assets: SpecAsset[]; facts: Facts[] } {
  const spec = specOf(v);
  const files = v.options.reverse ? [...spec.files].reverse() : spec.files;
  const all = (v.beside?.length ? [spec.files[0]!, ...spec.beside!] : files) as SpecAsset[];
  const facts = (k: number): Facts => {
    const { section, contrast, position, from } = (v.beside?.length && k ? undefined : v.planes?.[v.beside?.length ? 0 : k]) ?? {};
    return { section, contrast, position, from };
  };
  return { assets: keys.map((k) => all[k]!), facts: keys.map(facts) };
}

const SAME: Affine = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]]; // prettier-ignore
/** where the image at `k` of those laid on each other lies, in the voxels of the first one */
const laidAt = (v: VolumeInfo, k: number): Affine => (k ? v.beside![k - 1]!.matrix : SAME);
/** a flat place in the pixels of an image, as the matrix of an image on another one, and back */
const flatOf = ([, y, x]: Affine): Pose => ({ a: x![2]!, b: y![2]!, c: x![1]!, d: y![1]!, x: x![3]!, y: y![3]! });
const affineOf = (p: Pose): Affine => [[1, 0, 0, 0], [0, p.d, p.b, p.y], [0, p.c, p.a, p.x]]; // prettier-ignore

/** the images on each other that belong to that at `k`, by the first of them */
const groupIn = (v: VolumeInfo, k: number) => groupOf(v.beside ?? [], k);
/**
 * Where `moves` lies on `stays` when the page or a person laid it there; null: only the files say it, or nothing does, and the two open with
 * that. The two are opened on each other there, so that a second fit starts from what was kept. `on`: 1 when each was laid on other images only.
 */
export function placedNow(v: VolumeInfo, stays: number, moves: number): { matrix: Affine; by?: 'software'; on?: number } | null {
  if (v.beside?.length) {
    const hands = [stays, moves].flatMap((k) => (k ? (v.beside![k - 1]!.hand ?? []) : []));
    const back = inverse(laidAt(v, stays));
    if (!hands.length || !back) return null;
    const matrix = compose(back, laidAt(v, moves));
    if (groupIn(v, stays) !== groupIn(v, moves)) return { matrix, on: 1 };
    return { matrix, ...(hands.some((h) => h.by) ? { by: 'software' } : {}) };
  }
  const aligns = (v.planes ?? []).map((p) => p.align);
  const [a, b] = [aligns[stays], aligns[moves]];
  if (!a || !b || a.set !== b.set || (a.how === 'file' && b.how === 'file')) return null;
  const images = stackImages(v);
  const pose = after(invert(poseOf(images[stays]!, a)), poseOf(images[moves]!, b));
  return { matrix: affineOf(pose), ...([a, b].some((x) => x.how === 'software') ? { by: 'software' } : {}) };
}
/** the two as they were opened, laid as they lay before (placedNow) */
export function laidAsBefore(pair: VolumeInfo, at: ReturnType<typeof placedNow>): VolumeInfo {
  const b = pair.beside?.[0];
  if (!at || !b) return pair;
  const laid = layByHand(b, { ...handOf(at.matrix, b.size, at.by), ...(at.on ? { on: at.on } : {}) }, pair);
  return typeof laid === 'string' ? pair : { ...pair, beside: [laid, ...pair.beside!.slice(1)] };
}

export interface Back {
  info: VolumeInfo;
  /** the first image moved, and places are counted in its voxels: from a place before to the same place on the others now */
  moved?: Affine;
  say: string;
}
export const FIRST_MOVED =
  'The image that moved is the one that places are counted in. It stands still on the screen, and the others are laid on it anew.';
/** The image at `k`, not the first one, back where its file says. Those that were laid on it stay together. */
export function takenBack(v: VolumeInfo, k: number): VolumeInfo {
  const left = v.beside!.findIndex((_, i) => i !== k - 1 && groupIn(v, i + 1) === k) + 1;
  const beside = v.beside!.map((q, i) => {
    if (i === k - 1) return layByHand(q, null, v) as BesideImage;
    const g = groupIn(v, i + 1);
    return q.hand ? { ...q, hand: { ...q.hand, on: g === k ? left : g } } : q;
  });
  return { ...v, beside };
}
/**
 * The place found while the two were open on each other, in the images as they were open before. `b`: the image that moved, laid on the one that
 * stayed. Images that were laid on the one that moved go along, unless the two were together already: then it alone is corrected. Every other
 * image keeps its place on the one that stayed. A stack has the same rule (lay in align.ts).
 */
export function broughtBack(v: VolumeInfo, stays: number, moves: number, b: Pick<BesideImage, 'matrix' | 'hand' | 'how'>): Back | string {
  const by = b.hand?.by;
  if (v.beside?.length) {
    if (b.how === 'center' && moves) return { info: takenBack(v, moves), say: '' };
    const [g, from] = [groupIn(v, stays), groupIn(v, moves)];
    const goes = (k: number) => k === moves || (g !== from && groupIn(v, k) === from);
    const was = inverse(laidAt(v, moves));
    const now = compose(laidAt(v, stays), b.matrix);
    const step = was && compose(now, was);
    // the first image is the one that places are counted in: where it moves, all that do not go along go the other way
    const moved = step && goes(0) ? inverse(step) : null;
    if (!step || (goes(0) && !moved)) return 'The fit has no way back.';
    const beside = v.beside.map((q, i): BesideImage | string => {
      const k = i + 1;
      if (goes(k) === !!moved) return q;
      const own = groupIn(v, k);
      const together = own === g || own === from;
      const on = !together ? own : moved ? 0 : g;
      // who made the fit is said with the image that moved, or, where the first one did, with the one that it lies on
      const who = k === (moved ? stays : moves) || (!q.hand && together) ? by : q.hand?.by;
      // laid on the first image, the places that a person marked stay as they are
      const hand = k === moves && !stays && b.hand ? b.hand : handOf(k === moves ? now : compose(moved ?? step, laidAt(v, k)), q.size, who);
      const said: HandAlign = { ...hand, on };
      if (!on) delete said.on;
      return layByHand(q, said, v);
    });
    const bad = beside.find((q) => typeof q === 'string');
    if (bad !== undefined) return bad as string;
    return { info: { ...v, beside: beside as BesideImage[] }, ...(moved ? { moved } : {}), say: moved ? FIRST_MOVED : '' };
  }
  const images = stackImages(v);
  const planes: readonly PlaneInfo[] = v.planes ?? images.map(() => ({}));
  const aligns = images.map((_, i) => planes[i]?.align);
  // taken back to the middle of the other image: nothing says that they belong together
  if (b.how === 'center') return { info: { ...v, planes: withAligns(planes, letGo(aligns, moves)) }, say: '' };
  const pose = after(poseOf(images[stays]!, aligns[stays]), flatOf(b.matrix));
  const next = lay(images, aligns, moves, stays, pose, by === 'software' ? 'software' : b.how === 'hand' ? 'hand' : 'file');
  return { info: { ...v, planes: withAligns(planes, next) }, say: '' };
}
/** The view before, looking at the same place of the images that stayed. */
export function viewMoved(ng: NgState, moved?: Affine): NgState {
  const names = Object.keys(ng.dimensions ?? {});
  const at = ['z', 'y', 'x'].map((n) => names.indexOf(n));
  if (!moved || !ng.position || at[1]! < 0 || at[2]! < 0) return ng;
  const position = [...ng.position];
  const to = applied(moved, at.map((i) => (i < 0 ? 0.5 : position[i]!)) as [number, number, number]);
  at.forEach((i, k) => i >= 0 && (position[i] = to[k]!));
  return { ...ng, position };
}
interface NgState {
  dimensions?: Record<string, unknown>;
  position?: readonly number[];
  layers?: readonly LayerSpec[];
}

// ---------------------------------------------------------------- brightness and colors go along
type Controls = Readonly<Record<string, unknown>>;
/** how an image is shown: of a color image the settings of Display, else the controls of its layers */
export type Look = { color: ColorDisplay } | { gray: { controls: Controls; visible: boolean }[] };
/** the layers of an open image, and which settings of a stack are its own */
function layersOf(v: VolumeInfo, k: number) {
  const beside = v.beside?.length && k ? k - 1 : -1;
  const im = beside < 0 ? v : v.beside![beside]!;
  const names = (im.apart ? im.channels : im.channels.slice(0, 1)).map((_, c) => (beside < 0 ? apartName(c) : besideName(beside, c)));
  return { names, color: im.rgb && !im.apart, set: isColorStack(v) ? colorSetOf(v, k) : 0 };
}
/** How the open image at `k` is shown. null: in a way of its own, or its layer is gone. */
export function lookOf(v: VolumeInfo, layers: readonly LayerSpec[], k: number): Look | null {
  const { names, color, set } = layersOf(v, k);
  const own = names.map((n) => layers.find((l) => l.name === n));
  if (own.some((l) => !l || !(color ? isColorShader(l.shader) : isGrayShader(l.shader)))) return null;
  const controls = (l: LayerSpec) => (l.shaderControls ?? {}) as Controls;
  if (color) return { color: colorDisplay(controls(own[0]!), set) };
  const sorted = (c: Controls) => Object.fromEntries(Object.entries(c).sort(([a], [b]) => (a < b ? -1 : 1)));
  return { gray: own.map((l) => ({ controls: sorted(controls(l!)), visible: l!.visible !== false })) };
}
/** The layers with the open image at `k` shown so. An image of another kind stays as it is. */
export function withLook(v: VolumeInfo, layers: readonly LayerSpec[], k: number, look: Look | null): LayerSpec[] {
  const { names, set, color } = layersOf(v, k);
  if (!look || color !== 'color' in look) return [...layers];
  return layers.map((l) => {
    const c = names.indexOf(l.name);
    if (c < 0) return l;
    if ('color' in look) return { ...l, shaderControls: withColorDisplay((l.shaderControls ?? {}) as Controls, look.color, set) };
    const own = look.gray[c];
    if (!own) return l;
    const out: LayerSpec = { ...l, shaderControls: { ...own.controls } };
    if (names.length < 2) return out;
    if (own.visible) delete out.visible;
    else out.visible = false;
    return out;
  });
}
/**
 * What a person set while the two were open on each other, in the view before. `given`: how the two were shown when they opened. In a stack,
 * images of one stain have one setting: what was changed counts, and of two changes that of the image that moved.
 */
export function looksBack(
  before: { info: VolumeInfo; layers: readonly LayerSpec[]; stays: number; moves: number; given: readonly (Look | null)[] },
  pair: VolumeInfo,
  now: readonly LayerSpec[],
): LayerSpec[] {
  return [before.stays, before.moves].reduce<LayerSpec[]>(
    (l, k, i) => {
      const look = lookOf(pair, now, i);
      return JSON.stringify(look) === JSON.stringify(before.given[i]) ? l : withLook(before.info, l, k, look);
    },
    [...before.layers],
  );
}
/** where the way back leads, in words */
export const backTo = (o: OpenImages): string => (o.shown === 'on' ? `Back to all ${o.images.length} images` : APART);

// ---------------------------------------------------------------- images on each other, shown side by side
export const APART = 'Side by side';
/** Why images that lie on each other cannot stand side by side; '' when they can. null: a volume is among them, or nothing lies on another. */
export function notApart(v: VolumeInfo | null): string | null {
  if (!v?.beside?.length || [v, ...v.beside].some((q) => q.size[0] !== 1)) return null;
  const alike = v.beside.every((b) => b.dtype === v.dtype && b.channels.length === v.channels.length && b.rgb === v.rgb);
  return alike ? '' : 'Only images of one kind can stand side by side. These differ in their channels or in how their values are stored.';
}
/** The same images as a stack, `s` as it was opened, each where it lies on the others now, and at the pixel size that the first one has now. */
export function laidApart(v: VolumeInfo, s: VolumeInfo): VolumeInfo {
  const first = stackImages(s)[0]!;
  const um = v.voxel[2];
  let out = s;
  if (um !== null && um === v.voxel[1] && (!first.sized || Math.abs(first.um[0] / um - 1) > 1e-6)) {
    const pixels = [v, ...v.beside!].map((q) => q.voxel[2]);
    const planes = (s.planes ?? pixels.map(() => ({}))).map((p, i) => ({ ...p, ...(pixels[i] ? { pixel: pixels[i]! } : {}) }));
    out = { ...s, voxel: [s.voxel[0], null, null], planes };
  }
  const images = stackImages(out);
  const planes: readonly PlaneInfo[] = out.planes ?? images.map(() => ({}));
  let aligns = planes.map((p) => p.align);
  v.beside!.forEach((b, i) => {
    const g = groupIn(v, i + 1);
    const back = inverse(laidAt(v, g));
    if (g === i + 1 || !back) return; // laid on none
    const how = b.how === 'hand' ? (b.hand?.by ?? 'hand') : 'file';
    aligns = lay(images, aligns, i + 1, g, after(poseOf(images[g]!, aligns[g]), flatOf(compose(back, b.matrix))), how);
  });
  return { ...out, planes: withAligns(planes, aligns) };
}
