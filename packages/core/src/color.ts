// How a color image (a slide in bright or dark field) is shown: black and white point, brightness, contrast, gamma, saturation, or one color
// as gray. Display only: labels, exports and what a model reads take the stored values. The defaults show the stored values as they are.
// Black point to gamma act on the lightness of a pixel, not on red, green and blue, so the hue stays (lightness.ts).
// The settings are the shader controls of the image layer, so links and project files carry them. A stack can hold several contrasts of the
// same sections (Nissl, bright field, dark field), and what suits one is wrong for the other: its shader has COLOR_SETS sets of controls, one
// per contrast. Pure, but for contrastPerPart, which touches Neuroglancer's layers.
import { autoLook, drawn, evenness, tissueEdge, type Auto } from './autolook.js';
import { lightnessOf, toned, TONED_GLSL } from './lightness.js';
import type { PlaneInfo, VolumeInfo } from './source.js';
import type { ManagedLayerLike } from './viewer.js';

export interface ColorDisplay {
  /** lightness, 0 to 1 */
  black: number;
  white: number;
  brightness: number;
  contrast: number;
  gamma: number;
  saturation: number;
  /** 0: in color; 1, 2, 3: red, green or blue as gray; 4: luminance as gray */
  gray: number;
  /** 1: gray turned to its negative */
  invert: number;
  /** in which color space the lightness counts: COLOR_SPACES */
  space: number;
}
export const COLOR_DEFAULT: Readonly<ColorDisplay> = {
  black: 0,
  white: 1,
  brightness: 0,
  contrast: 1,
  gamma: 1,
  saturation: 1,
  gray: 0,
  invert: 0,
  space: 0,
};
/** smallest and largest value of each control, and its step */
export const COLOR_RANGE: Readonly<Record<keyof ColorDisplay, readonly [number, number, number]>> = {
  black: [0, 1, 0.002],
  white: [0, 1, 0.002],
  brightness: [-0.5, 0.5, 0.01],
  contrast: [0.2, 4, 0.05],
  gamma: [0.2, 3, 0.05],
  saturation: [0, 3, 0.05],
  gray: [0, 4, 1],
  invert: [0, 1, 1],
  space: [0, 1, 1],
};
const KEYS = Object.keys(COLOR_DEFAULT) as (keyof ColorDisplay)[];
export const COLOR_GRAYS = ['Color', 'Red', 'Green', 'Blue', 'Luminance'] as const;
/** contrasts of a stack with settings of their own; further ones share the last */
export const COLOR_SETS = 4;
const TAG = '// allineate color image v2';
const name = (k: keyof ColorDisplay, set: number) => (set ? `${k}_${set}` : k);
const LUMINANCE = [0.2126, 0.7152, 0.0722] as const;

/** The shader of a color image; `stack`: with a set of controls per contrast. */
export function colorShader(stack: boolean): string {
  const sets = Array.from({ length: stack ? COLOR_SETS : 1 }, (_, i) => i);
  const float = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
  // the set is chosen first, and the colors are computed once: where the page is drawn without a graphics card, every step counts
  const value = (k: keyof ColorDisplay) =>
    sets
      .slice(0, -1)
      .map((i) => `set == ${i} ? ${name(k, i)} : `)
      .join('') + name(k, sets.length - 1);
  return [
    TAG,
    ...(stack ? [`#uicontrol int set slider(min=0, max=${COLOR_SETS - 1}, default=0)`] : []),
    ...sets.flatMap((s) =>
      KEYS.map((k) => {
        const [lo, hi, step] = COLOR_RANGE[k];
        return k === 'gray' || k === 'invert' || k === 'space'
          ? `#uicontrol int ${name(k, s)} slider(min=${lo}, max=${hi}, default=${COLOR_DEFAULT[k]})`
          : `#uicontrol float ${name(k, s)} slider(min=${lo}, max=${hi}, step=${step}, default=${COLOR_DEFAULT[k]})`;
      }),
    ),
    `const vec3 LUMINANCE = vec3(${LUMINANCE.map(float).join(', ')});`,
    ...TONED_GLSL,
    'vec3 tone(vec3 v, float black, float white, float brightness, float contrast, float gamma, float saturation, int gray, int invert, int space) {',
    '  if (gray > 0) v = vec3(gray == 1 ? v.r : gray == 2 ? v.g : gray == 3 ? v.b : dot(v, LUMINANCE));',
    '  v = toned(v, black, white, brightness, contrast, gamma, saturation, gray > 0, space);',
    '  return gray > 0 && invert > 0 ? 1.0 - v : v;',
    '}',
    'void main() {',
    '  vec3 v = vec3(toNormalized(getDataValue(0)), toNormalized(getDataValue(1)), toNormalized(getDataValue(2)));',
    `  emitRGB(tone(v, ${KEYS.map(value).join(', ')}));`,
    '}',
  ].join('\n');
}
/** A stored color (0 to 1) as the shader draws it with these settings. */
export function drawnColor(p: Rgb, d: ColorDisplay): Rgb {
  const v = d.gray ? grayOf(p, d.gray) : 0;
  const out = toned(d.gray ? [v, v, v] : p, d, d.space, d.gray > 0);
  return d.gray && d.invert ? [1 - out[0], 1 - out[1], 1 - out[2]] : out;
}
export const isColorShader = (shader: unknown): boolean => typeof shader === 'string' && shader.startsWith(TAG);

type Stack = Pick<VolumeInfo, 'planes' | 'size' | 'shape'>;
export const isColorStack = (v: Pick<VolumeInfo, 'size' | 'shape'>): boolean => v.shape === 'sections' && v.size[0] > 1;
const KIND = /_(BF|DF|PC|DIC|FLUO|CONF|PLI)(?:\.[A-Za-z0-9]+)*$/;
const KIND_WORD = /^(brightfield|darkfield|phase contrast|interference contrast|fluorescence|confocal|polarized light)$/;
/** One stain in bright and in dark field is two contrasts here: the kind stands at the end of a BIDS file name (`_stain-FS_DF`). */
function contrastOf(p: PlaneInfo | undefined): string {
  const said = p?.contrast?.trim() ?? '';
  const kind = KIND_WORD.test(said) ? undefined : KIND.exec(p?.name ?? '')?.[1];
  return [said, kind].filter(Boolean).join(' ');
}
/** The contrasts of a stack, in the order of its planes; '' stands for images whose contrast is not known. */
export function contrastsOf(v: Stack): string[] {
  if (!isColorStack(v)) return [''];
  return [...new Set(Array.from({ length: v.size[0] }, (_, z) => contrastOf(v.planes?.[z])))];
}
/** the set of controls for plane `z` */
export const colorSetOf = (v: Stack, z: number): number =>
  Math.min(COLOR_SETS - 1, Math.max(0, contrastsOf(v).indexOf(isColorStack(v) ? contrastOf(v.planes?.[z]) : '')));
/** what a set of controls acts on, for the person: '' for all images on screen */
export function colorSetName(v: Stack, set: number): string {
  const all = contrastsOf(v);
  if (all.length < 2) return '';
  const mine = set === COLOR_SETS - 1 ? all.slice(set) : all.slice(set, set + 1);
  return mine.map((c) => c || 'no contrast given').join(', ');
}

type Controls = Readonly<Record<string, unknown>>;
export function colorDisplay(controls: Controls | undefined, set = 0): ColorDisplay {
  const out = { ...COLOR_DEFAULT };
  for (const k of KEYS) {
    const v = controls?.[name(k, set)];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.min(COLOR_RANGE[k][1], Math.max(COLOR_RANGE[k][0], v));
  }
  return out;
}
/** The shader controls with one set changed; `null`: back to the stored values. Defaults are left out, as Neuroglancer does. */
export function withColorDisplay(controls: Controls | undefined, change: Partial<ColorDisplay> | null, set = 0): Record<string, unknown> {
  const now = change ? { ...colorDisplay(controls, set), ...change } : COLOR_DEFAULT;
  const out: Record<string, unknown> = { ...controls };
  for (const k of KEYS) {
    const v = Math.round(Math.min(COLOR_RANGE[k][1], Math.max(COLOR_RANGE[k][0], now[k])) * 1000) / 1000;
    if (v === COLOR_DEFAULT[k] || (k === 'space' && isAsStored(now))) delete out[name(k, set)];
    else out[name(k, set)] = v;
  }
  return out;
}
export const isAsStored = (d: ColorDisplay): boolean => KEYS.every((k) => k === 'invert' || k === 'space' || d[k] === COLOR_DEFAULT[k]);

/** what Auto sets for a color image */
export type ColorLook = Auto;
/** from here on in all colors: white where nothing was scanned; next to an edge, lossy compression makes it a little darker */
const BLANK = 0.98;
type Rgb = readonly [number, number, number];
/** the pixels of an image that hold something, as parts of `most`: exactly black or white around an image is where nothing was scanned */
function scanned(data: ArrayLike<number>, n: number, most: number): Rgb[] {
  const out: Rgb[] = [];
  for (let i = 0; i < n; i++) {
    const p: Rgb = [data[i]! / most, data[n + i]! / most, data[2 * n + i]! / most];
    if (Math.max(...p) > 0 && Math.min(...p) < BLANK) out.push(p);
  }
  return out;
}
/** the color that is shown as gray (ColorDisplay.gray), or the luminance */
const grayOf = (p: Rgb, gray: number): number =>
  gray < 4 ? p[gray - 1]! : LUMINANCE[0] * p[0] + LUMINANCE[1] * p[1] + LUMINANCE[2] * p[2];
/** what black and white point count in a pixel: its lightness, or that of the gray it is shown as */
function valueOf(p: Rgb, gray: number, space: number): number {
  if (!gray) return lightnessOf(p, space);
  const v = grayOf(p, gray);
  return lightnessOf([v, v, v], space);
}
/** whether more of these values are light than dark, by the most common one */
function isBright(values: readonly number[]): boolean {
  const n = new Float64Array(100);
  for (const v of values) n[Math.min(99, Math.floor(v * 100))]!++;
  return n.indexOf(Math.max(...n)) >= 50;
}

/**
 * What suits a color image (autolook.ts), from its pixels in view and those of the whole plane, coarser. On a light background the glass
 * is the empty part. Null when there is nothing to see. `space`: COLOR_SPACES; the second one is gentler: its black point is at most half of
 * the white point, so pale tissue does not get very dark.
 */
export function colorLook(
  data: ArrayLike<number>,
  n: number,
  most: number,
  gray = 0,
  plane: { data: ArrayLike<number>; n: number } = { data, n },
  space = 0,
): ColorLook | null {
  const values = (d: ArrayLike<number>, k: number) => scanned(d, k, most).map((p) => valueOf(p, gray, space));
  const seen = values(data, n);
  const all = plane.data === data ? seen : values(plane.data, plane.n);
  const bright = isBright(all);
  const w = autoLook(seen, all, { bright, next: true });
  if (!w) return null;
  const look = { ...w, white: Math.min(1, w.white) };
  if (!space || look.black <= look.white / 2) return look;
  // the black point is held back; the gamma that suits it is found again
  const edge = tissueEdge(all, { bright, next: true })?.edge;
  const tissue = seen.filter((v) => edge === undefined || (bright ? v < edge : v > edge));
  const some = tissue.filter((_, i) => i % Math.ceil(tissue.length / 4096) === 0);
  const black = look.white / 2;
  let best = { gamma: 1, even: -1 };
  for (const gamma of GENTLE_GAMMAS) {
    const even = evenness(some.map((v) => drawn(v, { black, white: look.white, gamma })));
    if (even > best.even) best = { gamma, even };
  }
  return { ...look, black, gamma: best.gamma };
}
const GENTLE_GAMMAS = Array.from({ length: 29 }, (_, i) => Math.round(50 * 1.05 ** i) / 100); // 0.5 to 2

interface ControlsLike {
  state: ReadonlyMap<string, { trackable: { value: unknown } }>;
}
interface PartLayer {
  multiscaleSource?: unknown;
  shaderControlState?: ControlsLike;
  redrawNeeded?: { dispatch(): void };
}
const own = new WeakMap<ControlsLike, { from: ControlsLike; set: number }>();
/**
 * Each slide of a stack is drawn by a layer of its own inside Neuroglancer's image layer, and all read the same controls. This lets each read
 * the set of its contrast, so a bright-field and a dark-field image side by side both look right. `volumes`: the volume of each plane.
 */
export function contrastPerPart(l: ManagedLayerLike | undefined, volumes: readonly unknown[], setOf: (part: number) => number): void {
  for (const r of (l?.layer as { renderLayers?: Iterable<PartLayer> } | null | undefined)?.renderLayers ?? []) {
    const part = r.multiscaleSource ? volumes.indexOf(r.multiscaleSource) : -1;
    const now = r.shaderControlState;
    if (part < 0 || !now) continue;
    const mine = own.get(now);
    const set = setOf(part);
    if (mine?.set === set) continue;
    const from = mine?.from ?? now;
    const state = Object.create(from, {
      state: {
        get: () => {
          const all = new Map(from.state);
          const s = all.get('set');
          return s ? all.set('set', { ...s, trackable: { value: set } }) : all;
        },
      },
    }) as ControlsLike;
    own.set(state, { from, set });
    r.shaderControlState = state;
    r.redrawNeeded?.dispatch();
  }
}
