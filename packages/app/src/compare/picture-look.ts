// How a picture beside the stains is shown (#547): the MRI, the photo, or another slab in a view of its own. It has the same settings as an
// opened image of its kind (core gray.ts, color.ts) or as a stain (channels.ts). The set of views keeps what a person changed (ViewSet.looks), so
// it goes along to the next slab, and into links and project files. Display only. Pure.
import {
  AS_IT_IS,
  COLOR_RANGE,
  colorLook,
  colorDisplay,
  GRAY_RANGE,
  grayDisplay,
  grayTrack,
  isColorShader,
  isGrayShader,
  withColorDisplay,
  withGrayDisplay,
  type ColorDisplay,
  type ColorLook,
  type GrayDisplay,
  type LayerSpec,
} from '@allineate/core';
import { CHANNEL_SHADER, channelControls, channelFromLayer, channelKind, CONTROL_RANGE, MOST_LOG, normColor } from '../channels.js';

/** `gray`: an MRI; `color`: a photo; `stain`: a stain of another slab, whose black and white point count the logarithm */
export type PictureKind = 'gray' | 'color' | 'stain';
/** a setting as the panel has it; only the ones that a person changed */
export type Look = Partial<Omit<GrayDisplay, 'show'> & Omit<ColorDisplay, 'black' | 'white'>>;
/** by role (view-set.ts): `mri`, `photo`, `image:BF`, and each other slab for itself: `next`, `before`, or one by its name, `slab:MITU01/91/YO` */
export type Looks = Partial<Record<string, Look>>;
const LOOK_ROLE = /^(mri|image:[\w-]{1,24}|photo|next|before|slab:[\w-]{1,40}\/[\w-]{1,60}\/[\w-]{1,24})$/;
/** in a link or a file: the slabs that a person has set */
const MAX_LOOKS = 64;

/**
 * What Auto gives a color picture beside the stains: that is the photo of the slab, so it stays as stored, whatever its white balance. From the
 * colors alone, white matter without a warm cast looks like glass. Shown as gray, it has the rule of every gray image.
 */
export const photoAuto = (data: ArrayLike<number>, n: number, gray: number): ColorLook | null =>
  gray ? colorLook(data, n, 255, gray) : AS_IT_IS;

const ONE = { channel: 0, channels: 1 };
/** the numbers of an MRI are not whole ones */
const TYPE = 'float32';
export function pictureKind(l: LayerSpec): PictureKind | null {
  if (isGrayShader(l.shader)) return 'gray';
  if (isColorShader(l.shader)) return 'color';
  return channelKind(l) === 'custom' ? null : 'stain';
}
const controls = (l: LayerSpec) => (l.shaderControls ?? {}) as Record<string, unknown>;
/** how the layer is shown */
export function pictureLook(l: LayerSpec): Look {
  const kind = pictureKind(l);
  if (kind === 'gray') {
    const { black, white, brightness, contrast, gamma, color, fire } = grayDisplay(controls(l), ONE, TYPE);
    return { black, white, brightness, contrast, gamma, color, fire };
  }
  if (kind === 'color') return colorDisplay(controls(l));
  const { lo, hi, brightness, contrast, gamma, color, lut } = channelFromLayer(l);
  return { black: lo, white: hi, brightness, contrast, gamma, color, fire: lut === 'fire' };
}
/** the ends of the sliders of the two points */
export const pictureTrack = (l: LayerSpec): [number, number] =>
  pictureKind(l) === 'gray' ? grayTrack(controls(l), ONE, TYPE) : pictureKind(l) === 'color' ? [0, 1] : [0, MOST_LOG];
/** the layer as a person set it */
export function withLook(l: LayerSpec, look: Look | undefined): LayerSpec {
  if (!look || !Object.keys(look).length) return l;
  const kind = pictureKind(l);
  if (kind === 'gray') return { ...l, shaderControls: withGrayDisplay(controls(l), look, ONE, TYPE) };
  if (kind === 'color') return { ...l, shaderControls: withColorDisplay(controls(l), look) };
  if (!kind) return l;
  const c = channelFromLayer(l);
  const {
    black: lo = c.lo,
    white: hi = c.hi,
    fire,
    color = c.color,
    brightness = c.brightness,
    contrast = c.contrast,
    gamma = c.gamma,
  } = look;
  const d = { ...c, lo, hi, color, brightness, contrast, gamma, lut: (fire ?? c.lut === 'fire') ? ('fire' as const) : ('color' as const) };
  return { ...l, shader: CHANNEL_SHADER, shaderControls: channelControls(d) };
}
/** `look` with these settings changed; what is as the picture opened is left out. `change` null: all of it */
export function changedLook(l: LayerSpec, look: Look | undefined, change: Look | null): Look | undefined {
  const start = pictureLook(l) as Record<string, unknown>;
  const all = Object.entries({ ...look, ...change }).filter(([k]) => k in start);
  // the two points belong together
  const points = all.some(([k, v]) => (k === 'black' || k === 'white') && v !== start[k]);
  const out = Object.fromEntries(all.filter(([k, v]) => (k === 'black' || k === 'white' ? points : v !== start[k])));
  return change && Object.keys(out).length ? out : undefined;
}

const TONES = {
  ...GRAY_RANGE,
  saturation: COLOR_RANGE.saturation,
  gray: COLOR_RANGE.gray,
  invert: COLOR_RANGE.invert,
  ground: COLOR_RANGE.ground,
};
/** the settings in a link or a project file; what is not one is left out */
export function readLooks(x: unknown): Looks | undefined {
  const out: Looks = {};
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  for (const [key, value] of Object.entries(obj(x))
    .filter(([k]) => LOOK_ROLE.test(k))
    .slice(0, MAX_LOOKS)) {
    const o = obj(value);
    const look: Record<string, unknown> = {};
    const num = (v: unknown, lo: number, hi: number) =>
      typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null;
    const [lo, hi] = key === 'mri' ? [-1e9, 1e9] : key === 'photo' || key.startsWith('image:') ? [0, 1] : CONTROL_RANGE.hi;
    const [black, white] = [num(o.black, lo, hi), num(o.white, lo, hi)];
    if (black !== null && white !== null && black < white) Object.assign(look, { black, white });
    for (const [k, [a, b]] of Object.entries(TONES)) {
      const v = num(o[k], a, b);
      if (v !== null) look[k] = k === 'gray' || k === 'invert' || k === 'ground' ? Math.round(v) : v;
    }
    const color = normColor(o.color);
    if (color) look.color = color;
    if (typeof o.fire === 'boolean') look.fire = o.fire;
    if (Object.keys(look).length) out[key] = look as Look;
  }
  return Object.keys(out).length ? out : undefined;
}
