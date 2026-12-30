// How a color image (a slide in bright or dark field) is shown: black and white point, brightness, contrast, gamma, saturation, or one color
// as gray. Display only: labels, exports and what a model reads take the stored values. The defaults show the stored values as they are.
// Black point to gamma act on the lightness of a pixel, not on red, green and blue, so the hue stays (lightness.ts).
// The settings are the shader controls of the image layer, so links and project files carry them. A stack can hold several contrasts of the
// same sections (Nissl, bright field, dark field), and what suits one is wrong for the other: its shader has COLOR_SETS sets of controls, one
// per contrast. Pure, but for contrastPerPart, which touches Neuroglancer's layers.
import { autoLook, type Auto } from './autolook.js';
import { GROUND, lightnessOf, SEE_THROUGH, toLightness, toned, TONED_GLSL } from './lightness.js';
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
  /** what lies around the tissue, as Auto found it: GROUND (lightness.ts) */
  ground: number;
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
  ground: 0,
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
  ground: [0, 2, 1],
};
const KEYS = Object.keys(COLOR_DEFAULT) as (keyof ColorDisplay)[];
export const COLOR_GRAYS = ['Color', 'Red', 'Green', 'Blue', 'Luminance'] as const;
/** contrasts of a stack with settings of their own; further ones share the last */
export const COLOR_SETS = 4;
const TAG = '// allineate color image v2';
const name = (k: keyof ColorDisplay, set: number) => (set ? `${k}_${set}` : k);
const LUMINANCE = [0.2126, 0.7152, 0.0722] as const;

/**
 * The shader of a color image; `stack`: with a set of controls per contrast. `inOne`: the lightness that it would have, drawn in one color
 * (control `color`), so that two images on each other can be told apart; `negative` 1: what is dark gets the color, for tissue on white glass.
 * `hollow`: 0 in all colors stands for "no data" and is clear.
 */
export function colorShader(stack: boolean, inOne = false, hollow = false): string {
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
        return k === 'gray' || k === 'invert' || k === 'ground'
          ? `#uicontrol int ${name(k, s)} slider(min=${lo}, max=${hi}, default=${COLOR_DEFAULT[k]})`
          : `#uicontrol float ${name(k, s)} slider(min=${lo}, max=${hi}, step=${step}, default=${COLOR_DEFAULT[k]})`;
      }),
    ),
    ...(inOne ? ['#uicontrol vec3 color color(default="#ffffff")', '#uicontrol int negative slider(min=0, max=1, default=0)'] : []),
    `const vec3 LUMINANCE = vec3(${LUMINANCE.map(float).join(', ')});`,
    ...TONED_GLSL,
    'vec3 tone(vec3 v, float black, float white, float brightness, float contrast, float gamma, float saturation, int gray, int invert, int ground) {',
    '  if (gray > 0) v = vec3(gray == 1 ? v.r : gray == 2 ? v.g : gray == 3 ? v.b : dot(v, LUMINANCE));',
    '  v = toned(v, black, white, brightness, contrast, gamma, saturation, gray > 0, ground);',
    '  return gray > 0 && invert > 0 ? 1.0 - v : v;',
    '}',
    'void main() {',
    '  vec3 v = vec3(toNormalized(getDataValue(0)), toNormalized(getDataValue(1)), toNormalized(getDataValue(2)));',
    ...(hollow ? [`  if (v == vec3(0.0)) ${SEE_THROUGH}`] : []),
    ...(inOne
      ? [
          `  float seen = clamp(toLightness(tone(v, ${KEYS.map(value).join(', ')})).x, 0.0, 1.0);`,
          '  emitRGB(color * (negative > 0 ? 1.0 - seen : seen));',
        ]
      : [`  emitRGB(tone(v, ${KEYS.map(value).join(', ')}));`]),
    '}',
  ].join('\n');
}
/** A stored color (0 to 1) as the shader draws it with these settings. */
export function drawnColor(p: Rgb, d: ColorDisplay): Rgb {
  const v = d.gray ? grayOf(p, d.gray) : 0;
  const out = toned(d.gray ? [v, v, v] : p, d, d.gray > 0);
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
  if (kind === said) return said;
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
    if (v === COLOR_DEFAULT[k] || (k === 'ground' && isAsStored(now))) delete out[name(k, set)];
    else out[name(k, set)] = v;
  }
  return out;
}
export const isAsStored = (d: ColorDisplay): boolean => KEYS.every((k) => k === 'invert' || k === 'ground' || d[k] === COLOR_DEFAULT[k]);

/** what Auto sets for a color image; `of` is `stored` when it needs no change */
export type ColorLook = Omit<Auto, 'of'> & { of: Auto['of'] | 'stored'; ground: number };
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
/** the part of the pixels, black ones aside, that is white as stored */
function blankIn(data: ArrayLike<number>, n: number, most: number): number {
  let [some, white] = [0, 0];
  for (let i = 0; i < n; i++) {
    const p = [data[i]!, data[n + i]!, data[2 * n + i]!];
    if (Math.max(...p) > 0) some++;
    if (Math.min(...p) >= BLANK * most) white++;
  }
  return some ? white / some : 0;
}
/** the color that is shown as gray (ColorDisplay.gray), or the luminance */
const grayOf = (p: Rgb, gray: number): number =>
  gray < 4 ? p[gray - 1]! : LUMINANCE[0] * p[0] + LUMINANCE[1] * p[1] + LUMINANCE[2] * p[2];
/** whether more of these values are light than dark, by the most common one */
/** most of it is light: tissue on glass, not on a dark ground */
export function isBright(values: ArrayLike<number>): boolean {
  const n = new Float64Array(100);
  for (let i = 0; i < values.length; i++) n[Math.min(99, Math.floor(values[i]! * 100))]!++;
  return n.indexOf(Math.max(...n)) >= 50;
}
const middle = (v: readonly number[]): number => Float64Array.from(v).sort()[Math.floor(v.length / 2)]!;

/** how much a color image on glass is stretched, as the dark-field view on the front page is, and how far its tissue may then be from white */
const STRETCH = 2.94;
const FAR = 0.41;
/** on glass: a faint stain is stretched more, up to so much, until its tissue is this far from white */
const MOST = 6;
const NEAR = 0.2;
/** on a dark ground: where the ground is drawn, and how much lighter the tissue is than the ground */
export const DIM = 0.172;
const STEP = 0.24;
/** the darkest tissue on glass, a twentieth of it, is drawn no darker than this */
const DEEP = 0.4;
/** glass under a lamp is lighter than this, and a table that is darker than the second is no tissue */
const LAMP = [0.5, 0.45] as const;
/** the tint of a lamp: yellow, as far as this from gray */
const TINT = 0.08;
/** the ground of dark field is darker than this */
const NIGHT = 0.3;
/** a color this close to another is the same: of gray for glass, or of the light end for glass with a tint */
const PALE = 0.02;
/** the image as it is stored */
export const AS_IT_IS: ColorLook = { black: 0, white: 1, gamma: 1, of: 'stored', ground: GROUND.unknown };
/** the ground is not stretched into noise */
const DIMMEST = 8;
/** from this part of a plane on, what is white as stored is clean glass, unless a tenth of the rest is darker than any stain on glass: dark field */
const WHITE = 0.2;
const DARKEST = 0.2;
type Lab = readonly [number, number, number];
/** too few to tell from */
const FEW = 100;

/**
 * The lightness of glass: the most common one at the light end, where most has one color. Pale tissue is a little darker than that. Glass is
 * nearly gray; with another tint it has to stand out from what is darker. Null when the light end is something else, such as the tissue of a
 * slab that was photographed on a dark grid. `white`: there is clean glass, white as stored, so a light end with a tint, or one that does not
 * stand out, is tissue. When in doubt it is null: an image that stays as stored is no harm.
 */
function glassOf(all: readonly Lab[], white: boolean): number | null {
  const light = Float64Array.from(all, (p) => p[0]).sort()[Math.floor(0.97 * all.length)]! - 0.015;
  const end = all.filter((p) => p[0] >= light);
  const tints = [
    [0, 0],
    [middle(end.map((p) => p[1])), middle(end.map((p) => p[2]))],
  ] as const;
  const near = (p: Lab, k: number) => Math.hypot(p[1] - tints[k]![0]!, p[2] - tints[k]![1]!) < PALE;
  const enough = (k: number) => end.filter((p) => near(p, k)).length >= Math.max(FEW, 0.5 * end.length);
  const clean = white ? 1 : null;
  const k = [0, 1].find(enough);
  if (k === undefined || (k > 0 && white)) return clean;
  const [a, b] = tints[k]!;
  if (k > 0 && (b <= 0 || Math.abs(a) > b / 2 || Math.hypot(a, b) > TINT)) return null;
  const n = new Float64Array(200);
  for (const p of all) if (near(p, k)) n[Math.min(199, Math.floor(p[0] * 200))]!++;
  let peak = Math.floor(light * 200);
  for (let b = peak; b < 200; b++) if (n[b]! > n[peak]!) peak = b;
  // where there are more a little darker, this is not the peak, but one side of it: of the tissue beside clean glass, or of uneven glass
  const first = peak;
  const climb = (h: Float64Array, from: number): number => {
    const next = [from - 1, from - 2].filter((q) => q >= 0 && h[q]! > h[from]!).sort((p, q) => h[q]! - h[p]!)[0];
    return next === undefined ? from : climb(h, next);
  };
  peak = climb(n, peak);
  const sharp = Math.min(...[2, 3, 4].map((d) => n[Math.max(0, peak - d)]!)) <= n[peak]! / 2;
  if ((white || k > 0) && (first - peak > 1 || !sharp)) return clean;
  if (!sharp) {
    // uneven or noisy glass. Stored values are whole numbers, so one bin has two of them and the next has one: these weights even that out
    const about = climb(
      n.map((_, b) => [1, 6, 15, 20, 15, 6, 1].reduce((t, w, i) => t + w * (n[b + i - 3] ?? 0), 0)),
      peak,
    );
    peak = about;
    for (let b = Math.max(0, about - 3); b <= Math.min(199, about + 3); b++) if (n[b]! > n[peak]!) peak = b;
  }
  const glass = (peak + 0.5) / 200;
  if (first - peak > 12 || glass < LAMP[0]) return null;
  // light tissue that fills the view reaches as far to both sides of its peak. Beside glass there is tissue, far on the dark side
  const rest = all.filter((p) => p[0] < glass - 0.02);
  const lighter = all.filter((p) => p[0] > glass + 0.02).length;
  const sorted = Float64Array.from(all, (p) => p[0]).sort();
  const [low, high] = [0.05, 0.95].map((q) => sorted[Math.floor(q * all.length)]!);
  if (rest.length < 10 * lighter && glass - low! < 2 * (high! - glass)) return clean;
  // a slab on a table: what is darker is mostly dark and gray
  const [l, u, v] = [0, 1, 2].map((c) => (rest.length ? middle(rest.map((p) => p[c]!)) : 1));
  return l! < LAMP[1] && Math.hypot(u!, v!) < 2 * PALE ? clean : glass;
}
/** the lightness that parts dim from light pixels best (Otsu) */
function partedAt(values: readonly number[]): number {
  const BINS = 256;
  const top = values.reduce((a, b) => Math.max(a, b), 1e-6);
  const n = new Float64Array(BINS);
  for (const v of values) n[Math.min(BINS - 1, Math.floor((v / top) * BINS))]!++;
  const sum = n.reduce((t, k, b) => t + k * b, 0);
  let [best, at, below, part] = [-1, 0, 0, 0];
  for (let b = 0; b < BINS - 1; b++) {
    below += n[b]!;
    part += n[b]! * b;
    if (!below || below === values.length) continue;
    const apart = below * (values.length - below) * (part / below - (sum - part) / (values.length - below)) ** 2;
    if (apart > best) [best, at] = [apart, b + 1];
  }
  return (at / BINS) * top;
}

/**
 * What suits a color image, from its pixels in view and those of the whole plane, coarser: one stretch of the lightness, gentle enough that the
 * colors stay calm. On a light ground glass becomes white; on a dark one the ground stays nearly black, and dim tissue is lifted until it is
 * clear of it. An image that is far enough from its ground already is left as it is, and so is a light one without glass, such as a photo.
 * Shown as gray, it has the rule of every gray image (autolook.ts). Null when there is nothing to see.
 */
export function colorLook(
  data: ArrayLike<number>,
  n: number,
  most: number,
  gray = 0,
  plane: { data: ArrayLike<number>; n: number } = { data, n },
): ColorLook | null {
  const here = scanned(data, n, most);
  const everything = plane.data === data ? here : scanned(plane.data, plane.n, most);
  if (here.length < FEW || everything.length < FEW) return null;
  if (gray) {
    const value = (p: Rgb) => lightnessOf([grayOf(p, gray), grayOf(p, gray), grayOf(p, gray)]);
    const all = everything.map(value);
    const w = autoLook(here.map(value), all, { bright: isBright(all), next: true });
    return w && { ...w, white: Math.min(1, w.white), ground: GROUND.unknown };
  }
  const all = everything.map(toLightness);
  const lights = all.map((p) => p[0]);
  const seen = here.map(lightnessOf);
  const dark = Float64Array.from(lights).sort()[Math.floor(0.1 * lights.length)]! < DARKEST;
  const white = !dark && blankIn(plane.data, plane.n, most) >= WHITE;
  const edge = partedAt(lights);
  const under = lights.filter((l) => l < edge);
  if (isBright(lights) || white || (under.length >= FEW && middle(under) >= NIGHT)) {
    const glass = glassOf(all, white);
    if (glass === null) return AS_IT_IS;
    const tissue = seen.filter((l) => l < glass - 0.02);
    if (tissue.length < FEW) return null;
    const top = glass - 0.008; // the noise of glass is white as well
    const away = Math.max(top - middle(tissue), 0.001);
    const deep = Math.max(top - Float64Array.from(tissue).sort()[Math.floor(0.05 * tissue.length)]!, 0.001);
    const stretch = Math.max(1, Math.min(MOST, FAR / away, (1 - DEEP) / deep, Math.max(STRETCH, NEAR / away)));
    return { black: Math.max(0, top - 1 / stretch), white: top, gamma: 1, of: 'tissue', ground: GROUND.light };
  }
  if (under.length < FEW || lights.length - under.length < FEW) return null;
  const lit = seen.filter((l) => l >= edge);
  if (lit.length < FEW) return null;
  const [ground, tissue] = [middle(under), middle(lit)];
  const stretch = Math.min(DIMMEST, Math.max(1, STEP / Math.max(tissue - ground, 0.001)));
  if (stretch === 1) return AS_IT_IS;
  // a ground that is nearly black stays black, and the tissue is lifted as far
  const black = ground - DIM / stretch;
  const range = black < 0 ? Math.min(1, tissue / FAR) : 1 / stretch;
  return { black: Math.max(0, black), white: Math.min(1, Math.max(0, black) + range), gamma: 1, of: 'tissue', ground: GROUND.dark };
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
