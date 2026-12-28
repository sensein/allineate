// How a color image (a slide in bright or dark field) is shown: black and white point, brightness, contrast, gamma, saturation, or one color
// as gray. Display only: labels, exports and what a model reads take the stored values. The defaults show the stored values as they are.
// The settings are the shader controls of the image layer, so links and project files carry them. A stack can hold several contrasts of the
// same sections (Nissl, bright field, dark field), and what suits one is wrong for the other: its shader has COLOR_SETS sets of controls, one
// per contrast. Pure, but for contrastPerPart, which touches Neuroglancer's layers.
import { autoLook, type Auto, type Range } from './autolook.js';
import type { PlaneInfo, VolumeInfo } from './source.js';
import type { ManagedLayerLike } from './viewer.js';

export interface ColorDisplay {
  /** parts of the range, 0 to 1 */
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
};
const KEYS = Object.keys(COLOR_DEFAULT) as (keyof ColorDisplay)[];
export const COLOR_GRAYS = ['Color', 'Red', 'Green', 'Blue', 'Luminance'] as const;
/** contrasts of a stack with settings of their own; further ones share the last */
export const COLOR_SETS = 4;
const TAG = '// allineate color image v1';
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
        return k === 'gray' || k === 'invert'
          ? `#uicontrol int ${name(k, s)} slider(min=${lo}, max=${hi}, default=${COLOR_DEFAULT[k]})`
          : `#uicontrol float ${name(k, s)} slider(min=${lo}, max=${hi}, step=${step}, default=${COLOR_DEFAULT[k]})`;
      }),
    ),
    `const vec3 LUMINANCE = vec3(${LUMINANCE.map(float).join(', ')});`,
    'vec3 tone(vec3 v, float black, float white, float brightness, float contrast, float gamma, float saturation, int gray, int invert) {',
    '  if (gray > 0) v = vec3(gray == 1 ? v.r : gray == 2 ? v.g : gray == 3 ? v.b : dot(v, LUMINANCE));',
    '  // the same for all three colors, so the hue stays; what is at its default is left out, so the stored values stay as they are',
    '  if (black != 0.0 || white != 1.0) v = (v - black) / max(white - black, 0.002);',
    '  if (contrast != 1.0 || brightness != 0.0) v = (v - 0.5) * contrast + 0.5 + brightness;',
    '  v = clamp(v, 0.0, 1.0);',
    '  float m = max(v.r, max(v.g, v.b));',
    '  if (gamma != 1.0 && m > 0.0) v *= pow(m, gamma) / m;',
    '  if (saturation != 1.0) v = clamp(mix(vec3(dot(v, LUMINANCE)), v, saturation), 0.0, 1.0);',
    '  return gray > 0 && invert > 0 ? 1.0 - v : v;',
    '}',
    'void main() {',
    '  vec3 v = vec3(toNormalized(getDataValue(0)), toNormalized(getDataValue(1)), toNormalized(getDataValue(2)));',
    `  emitRGB(tone(v, ${KEYS.map(value).join(', ')}));`,
    '}',
  ].join('\n');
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
    if (v === COLOR_DEFAULT[k]) delete out[name(k, set)];
    else out[name(k, set)] = v;
  }
  return out;
}
export const isAsStored = (d: ColorDisplay): boolean => KEYS.every((k) => k === 'invert' || d[k] === COLOR_DEFAULT[k]);

/** what Auto sets for a color image */
export type ColorLook = Auto;
/** below this, the brightest color of nearly all pixels, an image is dark */
const DARK = 0.35;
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
/** what the shader takes for the value of a pixel: its luminance, or the color that is shown as gray (ColorDisplay.gray) */
const valueOf = (p: Rgb, gray: number): number =>
  gray > 0 && gray < 4 ? p[gray - 1]! : LUMINANCE[0] * p[0] + LUMINANCE[1] * p[1] + LUMINANCE[2] * p[2];
/** whether more of these values are light than dark, by the most common one */
function isBright(values: readonly number[]): boolean {
  const n = new Float64Array(100);
  for (const v of values) n[Math.min(99, Math.floor(v * 100))]!++;
  return n.indexOf(Math.max(...n)) >= 50;
}

/** Almost nothing of this image can be seen as stored. `data`: red, green and blue one after the other (`n` pixels), parts of `most`. */
export function isDark(data: ArrayLike<number>, n: number, most: number): boolean {
  const all = scanned(data, n, most);
  if (all.length < 100 || isBright(all.map((p) => valueOf(p, 0)))) return false;
  const top = all.map((p) => Math.max(...p)).sort((a, b) => a - b);
  return top[Math.floor(0.95 * top.length)]! < DARK;
}
/**
 * What suits a color image (autolook.ts), from its pixels in view and those of the whole plane, coarser. On a light background the glass
 * is the empty part. Null when there is nothing to see.
 */
export function colorLook(
  data: ArrayLike<number>,
  n: number,
  most: number,
  gray = 0,
  plane: { data: ArrayLike<number>; n: number } = { data, n },
): ColorLook | null {
  const seen = scanned(data, n, most);
  const all = scanned(plane.data, plane.n, most).map((p) => valueOf(p, gray));
  const w = autoLook(
    seen.map((p) => valueOf(p, gray)),
    all,
    {
      bright: isBright(all),
      next: true,
      ...(gray ? {} : { gray: (i: number, r: Range) => luminanceOf(seen[i]!, r), top: seen.map((p) => Math.max(...p)) }),
    },
  );
  return w && { ...w, white: Math.min(1, w.white) };
}
/** how bright the shader draws a pixel: gamma counts for its brightest color, and the others follow */
function luminanceOf(p: Rgb, r: Range): number {
  const at = (v: number) => Math.min(1, Math.max(0, (v - r.black) / (r.white - r.black)));
  const v = [at(p[0]), at(p[1]), at(p[2])] as const;
  const m = Math.max(...v);
  return m > 0 ? valueOf(v, 0) * m ** (r.gamma - 1) : 0;
}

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
