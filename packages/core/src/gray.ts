// How an image without colors of its own is shown: an MRI, an X-ray volume, or each channel of an image that has several. Every channel has
// a black and a white point (stored values), brightness, contrast, gamma, and a color or the fire look-up table. Display only, as for color
// images (color.ts): labels, exports and what a model reads take the stored values. At its defaults a channel looks as with a plain shader
// that maps the values between the two points to black and white. The settings are the shader controls of the image layer, so links and
// project files carry them; Neuroglancer keeps the two points as `range` and the ends of our sliders as `window` of one control. Pure.
import { SEE_THROUGH } from './lightness.js';
import type { DataType } from './volumes.js';

export interface GrayDisplay {
  show: boolean;
  /** `#rrggbb` */
  color: string;
  /** the fire look-up table (black, red, yellow, white) in place of the color */
  fire: boolean;
  /** the stored values that are shown black and white */
  black: number;
  white: number;
  brightness: number;
  contrast: number;
  gamma: number;
}
type Tone = 'brightness' | 'contrast' | 'gamma';
/** smallest and largest value of each control, its step and its default; as for color images (COLOR_RANGE) */
export const GRAY_RANGE: Readonly<Record<Tone, readonly [number, number, number, number]>> = {
  brightness: [-0.5, 0.5, 0.01, 0],
  contrast: [0.2, 4, 0.05, 1],
  gamma: [0.2, 3, 0.05, 1],
};
const TONES = Object.keys(GRAY_RANGE) as Tone[];
/** channels that one layer adds up; further ones are not shown */
export const FILE_CHANNELS_MAX = 8;

/**
 * Values of a channel, measured in the image: black and white point, and the lowest and the highest value, which are the ends of the sliders.
 */
export type ValueWindow = readonly [black: number, white: number, lowest?: number, highest?: number];
type Stored = number | string;
const MOST = 2n ** 64n - 1n;
/** A stored value as Neuroglancer writes it: whole numbers of 64 bits are text, since a number in JavaScript does not hold all of them. */
const written = (v: number, dtype?: DataType): Stored =>
  dtype === 'uint64' ? String(v >= 2 ** 64 ? MOST : BigInt(Math.max(0, Math.round(v)))) : v;
/** a measured window as the shader control `value` */
export const windowControl = ([black, white, lowest, highest]: ValueWindow, dtype?: DataType): { range: Stored[]; window?: Stored[] } => {
  const both = (a: number, b: number) => [written(a, dtype), written(b, dtype)];
  return {
    range: both(black, white),
    ...(lowest === undefined || highest === undefined
      ? {}
      : { window: both(Math.min(black, white, lowest), Math.max(black, white, highest)) }),
  };
};

const TAG = '// allineate gray image v1';
/**
 * The shader of a layer with `channels` channels, added up in their colors; the controls of channel `i` end with its number when there are
 * several. `hollow`: 0 stands for "no data" and lets the images under it through (BesideImage.hollow); for one channel only.
 */
export function grayShader(channels: number, hollow = false): string {
  const n = Math.min(channels, FILE_CHANNELS_MAX);
  const ends = n > 1 ? Array.from({ length: n }, (_, i) => String(i)) : [''];
  const toned = (s: string) => `tone(value${s}(), ${TONES.map((k) => k + s).join(', ')})`;
  return [
    TAG,
    ...ends.flatMap((s) => [
      `#uicontrol invlerp value${s}${n > 1 ? `(channel=${s})` : ''}`,
      `#uicontrol vec3 color${s} color(default="#ffffff")`,
      `#uicontrol bool fire${s} checkbox(default=false)`,
      ...(n > 1 ? [`#uicontrol bool show${s} checkbox(default=true)`] : []),
      ...TONES.map((k) => {
        const [lo, hi, step, normal] = GRAY_RANGE[k];
        return `#uicontrol float ${k}${s} slider(min=${lo}, max=${hi}, step=${step}, default=${normal})`;
      }),
    ]),
    // no name of a control here: Neuroglancer puts `false` or `true` in place of the name of a check box
    'float tone(float u, float light, float steep, float power) {',
    '  // what is at its default is left out: every step counts where the page is drawn without a graphics card',
    '  if (steep != 1.0 || light != 0.0) u = clamp((u - 0.5) * steep + 0.5 + light, 0.0, 1.0);',
    '  return power != 1.0 ? pow(u, power) : u;',
    '}',
    'vec3 tint(float u, vec3 rgb, bool lut) {',
    '  return lut ? clamp(vec3(3.0 * u, 3.0 * u - 1.0, 3.0 * u - 2.0), 0.0, 1.0) : rgb * u;',
    '}',
    'void main() {',
    ...(hollow && n === 1 ? [`  if (float(toRaw(getDataValue())) == 0.0) ${SEE_THROUGH}`] : []),
    ...(n > 1
      ? [
          '  vec3 v = vec3(0.0);',
          ...ends.map((s) => `  if (show${s}) v += tint(${toned(s)}, color${s}, fire${s});`),
          '  emitRGB(min(v, vec3(1.0)));',
        ]
      : [
          `  float u = ${toned('')};`,
          '  // in 3-D, gray lets the dark parts through and a color does not',
          '  if (!fire && color == vec3(1.0)) emitGrayscale(u);',
          '  else emitRGB(tint(u, color, fire));',
        ]),
    '}',
  ].join('\n');
}
export const isGrayShader = (shader: unknown): boolean => typeof shader === 'string' && shader.startsWith(TAG);

// ---- the settings of one channel, read from the controls of its layer and written to them

type Controls = Readonly<Record<string, unknown>>;
/** a channel of a layer: its number, and how many the layer has */
export interface ChannelAt {
  channel: number;
  channels: number;
}
const key = (k: string, at: ChannelAt) => (at.channels > 1 ? `${k}${at.channel}` : k);
/** what a type can hold; Neuroglancer takes it for black and white when nothing was measured */
const LIMITS: Readonly<Record<DataType, readonly [number, number]>> = {
  uint8: [0, 255],
  int8: [-128, 127],
  uint16: [0, 65535],
  int16: [-32768, 32767],
  uint32: [0, 2 ** 32 - 1],
  int32: [-(2 ** 31), 2 ** 31 - 1],
  uint64: [0, 2 ** 64],
  float32: [0, 1],
};
/** a whole number of 64 bits, as Neuroglancer writes it */
export const isWholeText = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(v) && BigInt(v) <= MOST;
const pair = (v: unknown): [number, number] | null => {
  if (!Array.isArray(v) || v.length !== 2) return null;
  const n = v.map((x) => (isWholeText(x) ? Number(x) : x));
  return n.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (n as [number, number]) : null;
};
/** the smallest step from a stored value to another one: 1 for whole numbers, more where a number in JavaScript cannot tell them apart */
const nextTo = (v: number, dtype: DataType, span: number): number =>
  dtype === 'float32' ? span / 1000 : Math.max(1, 2 ** (Math.floor(Math.log2(Math.abs(v) || 1)) - 51));
const between = (v: unknown, [lo, hi, , normal]: readonly [number, number, number, number]): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : normal;

export function grayDisplay(controls: Controls | undefined, at: ChannelAt, dtype: DataType): GrayDisplay {
  const get = (k: string) => controls?.[key(k, at)];
  const [black, white] = pair((get('value') as { range?: unknown } | undefined)?.range) ?? LIMITS[dtype];
  const color = get('color');
  return {
    show: get('show') !== false,
    color: typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : '#ffffff',
    fire: get('fire') === true,
    black,
    white,
    brightness: between(get('brightness'), GRAY_RANGE.brightness),
    contrast: between(get('contrast'), GRAY_RANGE.contrast),
    gamma: between(get('gamma'), GRAY_RANGE.gamma),
  };
}
/** The controls with one channel as in `opened`, the controls that the image opened with. */
export function withGrayOpened(controls: Controls | undefined, opened: Controls, at: ChannelAt): Record<string, unknown> {
  const out: Record<string, unknown> = { ...controls };
  for (const k of ['value', 'color', 'fire', 'show', ...TONES].map((q) => key(q, at)))
    if (opened[k] === undefined) delete out[k];
    else out[k] = opened[k];
  return out;
}
/** The ends of the sliders for the two points, as stored values: those that were measured, else a little more than the points take up. */
export function grayTrack(controls: Controls | undefined, at: ChannelAt, dtype: DataType): [number, number] {
  const value = controls?.[key('value', at)] as { range?: unknown; window?: unknown } | undefined;
  const range = pair(value?.range);
  if (!range) return [...LIMITS[dtype]];
  const [lo, hi] = [Math.min(...range), Math.max(...range)];
  const window = pair(value?.window);
  if (window && window[1] > window[0]) return [Math.min(lo, window[0]), Math.max(hi, window[1])];
  const most = hi + (hi - lo || 1) / 4;
  return dtype === 'float32' ? [Math.min(0, lo), most] : [Math.min(0, lo), Math.min(LIMITS[dtype][1], Math.ceil(most))];
}
/** The controls with one channel changed; the other channels keep theirs. Defaults are left out, as Neuroglancer does. */
export function withGrayDisplay(
  controls: Controls | undefined,
  change: Partial<GrayDisplay>,
  at: ChannelAt,
  dtype: DataType,
): Record<string, unknown> {
  const now = { ...grayDisplay(controls, at, dtype), ...change };
  const out: Record<string, unknown> = { ...controls };
  const put = (k: string, v: unknown, normal: unknown) => {
    if (v === normal) delete out[key(k, at)];
    else out[key(k, at)] = v;
  };
  if (change.black !== undefined || change.white !== undefined) {
    const [lowest, highest] = grayTrack(controls, at, dtype);
    const stored = (v: number) => (dtype === 'float32' ? Number(v.toPrecision(6)) : Math.round(v));
    let black = stored(now.black);
    let white = stored(now.white);
    // the two never meet: whole numbers that are close can round to one
    if (white === black) {
      const step = nextTo(black, dtype, highest - lowest);
      if (black + step > highest) black -= step;
      else white += step;
    }
    out[key('value', at)] = windowControl([black, white, lowest, highest], dtype);
  }
  if (at.channels > 1) put('show', now.show, true);
  put('color', now.color, '#ffffff');
  put('fire', now.fire, false);
  for (const k of TONES) put(k, Math.round(between(now[k], GRAY_RANGE[k]) * 1000) / 1000, GRAY_RANGE[k][3]);
  return out;
}
