// The two ways to set the brightness of a color image without changing its hue: only the lightness of a pixel is mapped, in a color space made for
// how people see (CIELAB, or OKLab), and its color follows. The same numbers make the text of the shader (color.ts) and the functions
// here, with which Auto measures and tests compare. Colors are sRGB, 0 to 1; lightness is 0 (black) to 1 (white). Pure.

export type Triple = readonly [number, number, number];
/** ColorDisplay.space, in this order; the first is the default */
export const COLOR_SPACES = ['CIELAB', 'OKLab, gentler'] as const;
/** how far the strength of a color follows the contrast */
const FOLLOW = 0.35;
/** Darker than this (CIELAB, OKLab), a color fades to gray: the last steps of 8 bits have colors by chance. */
const DARK = [0.02, 0.12] as const;
/** halvings to find the strongest color that the screen can show */
const STEPS = 8;
type Rows = readonly [Triple, Triple, Triple];

// CIELAB for the white of sRGB (D65)
const XYZ: Rows = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.072175],
  [0.0193339, 0.119192, 0.9503041],
];
const XYZ_BACK: Rows = [
  [3.2404542, -1.5371385, -0.4985314],
  [-0.969266, 1.8760108, 0.041556],
  [0.0556434, -0.2040259, 1.0572252],
];
const WHITE: Triple = [0.95047, 1, 1.08883];
const SMALL = 216 / 24389;
const SLOPE = 24389 / 27;
// OKLab (Ottosson 2020)
const CONES: Rows = [
  [0.4122214708, 0.5363325363, 0.0514459929],
  [0.2119034982, 0.6806995451, 0.1073969566],
  [0.0883024619, 0.2817188376, 0.6299787005],
];
const OK: Rows = [
  [0.2104542553, 0.793617785, -0.0040720468],
  [1.9779984951, -2.428592205, 0.4505937099],
  [0.0259040371, 0.7827717662, -0.808675766],
];
const OK_BACK: Rows = [
  [1, 0.3963377774, 0.2158037573],
  [1, -0.1055613458, -0.0638541728],
  [1, -0.0894841775, -1.291485548],
];
const CONES_BACK: Rows = [
  [4.0767416621, -3.3077115913, 0.2309699292],
  [-1.2684380046, 2.6097574011, -0.3413193965],
  [-0.0041960863, -0.7034186147, 1.707614701],
];

const dot = (a: Triple, b: Triple) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const times = (m: Rows, v: Triple): Triple => [dot(m[0], v), dot(m[1], v), dot(m[2], v)];
const each = (v: Triple, f: (x: number, i: number) => number): Triple => [f(v[0], 0), f(v[1], 1), f(v[2], 2)];
const cut = (x: number) => Math.min(1, Math.max(0, x));
const linear = (x: number) => (x < 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const encoded = (x: number) => (x < 0.0031308 ? 12.92 * Math.max(0, x) : 1.055 * x ** (1 / 2.4) - 0.055);
const root = (t: number) => (t < SMALL ? (SLOPE * t + 16) / 116 : Math.cbrt(t));
const cube = (f: number) => (f ** 3 < SMALL ? (116 * f - 16) / SLOPE : f ** 3);

/** [lightness, and two numbers for the color] */
export function toLightness(rgb: Triple, space: number): Triple {
  const v = each(rgb, linear);
  if (space) return times(OK, each(times(CONES, v), Math.cbrt));
  const f = each(times(XYZ, v), (x, i) => root(x / WHITE[i]!));
  return [1.16 * f[1] - 0.16, 5 * (f[0] - f[1]), 2 * (f[1] - f[2])];
}
/** back to linear red, green, and blue, which may lie outside of 0 to 1 */
function toLinear(s: Triple, space: number): Triple {
  if (space)
    return times(
      CONES_BACK,
      each(times(OK_BACK, s), (x) => x ** 3),
    );
  const y = (s[0] + 0.16) / 1.16;
  return times(
    XYZ_BACK,
    each([y + s[1] / 5, y, y - s[2] / 2], (f, i) => WHITE[i]! * cube(f)),
  );
}
/** the lightness of a color */
export const lightnessOf = (rgb: Triple, space: number): number => cut(toLightness(rgb, space)[0]);

export interface Tone {
  black: number;
  white: number;
  brightness: number;
  contrast: number;
  gamma: number;
  saturation: number;
}
const isOff = (t: Tone) => t.black === 0 && t.white === 1 && t.brightness === 0 && t.contrast === 1 && t.gamma === 1 && t.saturation === 1;
/** A color as the shader draws it. `gray`: it is a gray already, and stays one. */
export function toned(rgb: Triple, t: Tone, space: number, gray = false): Triple {
  if (isOff(t)) return rgb;
  const s = toLightness(rgb, space);
  const x = cut(((s[0] - t.black) / Math.max(t.white - t.black, 0.002) - 0.5) * t.contrast + 0.5 + t.brightness);
  const light = x ** t.gamma;
  if (light <= 0 || light >= 1) return [light, light, light];
  const at = (k: number) => toLinear([light, s[1] * k, s[2] * k], space);
  const fits = (v: Triple) => Math.min(...v) >= -0.0001 && Math.max(...v) <= 1.0001;
  const spread = (1 / Math.max(1 - t.black / Math.max(t.white, 0.002), 0.002)) ** FOLLOW;
  const dark = DARK[space ? 1 : 0];
  const strong = gray ? 0 : t.saturation * spread * Math.max(1, light / Math.max(s[0], dark)) * cut(s[0] / dark);
  let v = at(strong);
  if (!fits(v)) {
    let [lo, hi] = [0, strong];
    for (let i = 0; i < STEPS; i++) {
      const k = (lo + hi) / 2;
      if (fits(at(k))) lo = k;
      else hi = k;
    }
    v = at(lo);
  }
  return each(v, (y) => cut(encoded(y)));
}

const num = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
const vec = (v: Triple) => `vec3(${v.map(num).join(', ')})`;
/** the rows stand as columns: `v * M` is then each row times v */
const mat = (name: string, m: Rows) => `const mat3 ${name} = mat3(${m.map(vec).join(', ')});`;
/** The same as toned(), for the shader: `vec3 toned(vec3 v, black, white, brightness, contrast, gamma, saturation, bool gray, int space)`. */
export const TONED_GLSL: readonly string[] = [
  mat('XYZ', XYZ),
  mat('XYZ_BACK', XYZ_BACK),
  mat('CONES', CONES),
  mat('OK', OK),
  mat('OK_BACK', OK_BACK),
  mat('CONES_BACK', CONES_BACK),
  `const vec3 WHITE = ${vec(WHITE)};`,
  'vec3 toLinear(vec3 s, int space) {',
  '  if (space > 0) { vec3 c = s * OK_BACK; return (c * c * c) * CONES_BACK; }',
  '  float y = (s.x + 0.16) / 1.16;',
  '  vec3 f = vec3(y + s.y / 5.0, y, y - s.z / 2.0);',
  '  vec3 c = f * f * f;',
  `  return (WHITE * mix((116.0 * f - 16.0) / ${num(SLOPE)}, c, step(${num(SMALL)}, c))) * XYZ_BACK;`,
  '}',
  'vec3 toLightness(vec3 v, int space) {',
  '  v = mix(v / 12.92, pow((v + 0.055) / 1.055, vec3(2.4)), step(0.04045, v));',
  '  if (space > 0) return pow(max(v * CONES, 0.0), vec3(1.0 / 3.0)) * OK;',
  '  vec3 t = max(v * XYZ, 0.0) / WHITE;',
  `  vec3 f = mix((${num(SLOPE)} * t + 16.0) / 116.0, pow(t, vec3(1.0 / 3.0)), step(${num(SMALL)}, t));`,
  '  return vec3(1.16 * f.y - 0.16, 5.0 * (f.x - f.y), 2.0 * (f.y - f.z));',
  '}',
  'bool fits(vec3 v) { return min(v.r, min(v.g, v.b)) >= -0.0001 && max(v.r, max(v.g, v.b)) <= 1.0001; }',
  'vec3 toned(vec3 v, float black, float white, float brightness, float contrast, float gamma, float saturation, bool gray, int space) {',
  '  // what is at its default is left out, so the stored values stay as they are',
  '  if (black == 0.0 && white == 1.0 && brightness == 0.0 && contrast == 1.0 && gamma == 1.0 && saturation == 1.0) return v;',
  '  vec3 s = toLightness(v, space);',
  '  float light = clamp(((s.x - black) / max(white - black, 0.002) - 0.5) * contrast + 0.5 + brightness, 0.0, 1.0);',
  '  if (light > 0.0) light = pow(light, gamma);',
  '  if (light <= 0.0 || light >= 1.0) return vec3(light);',
  `  float spread = pow(1.0 / max(1.0 - black / max(white, 0.002), 0.002), ${num(FOLLOW)});`,
  `  float dark = space > 0 ? ${num(DARK[1])} : ${num(DARK[0])};`,
  '  float k = gray ? 0.0 : saturation * spread * max(1.0, light / max(s.x, dark)) * clamp(s.x / dark, 0.0, 1.0);',
  '  // the hue stays: a color that the screen cannot show gets weaker, and is not cut off',
  '  v = toLinear(vec3(light, s.yz * k), space);',
  '  if (!fits(v)) {',
  '    float lo = 0.0;',
  `    for (int i = 0; i < ${STEPS}; i++) { float m = (lo + k) / 2.0; if (fits(toLinear(vec3(light, s.yz * m), space))) lo = m; else k = m; }`,
  '    v = toLinear(vec3(light, s.yz * lo), space);',
  '  }',
  '  v = max(v, 0.0);',
  '  return clamp(mix(12.92 * v, 1.055 * pow(v, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, v)), 0.0, 1.0);',
  '}',
];
