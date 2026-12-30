// How the brightness of a color image is set without changing its hue: only the lightness of a pixel is mapped, in a color space made for how
// people see (OKLab), and its color follows. The same numbers make the text of the shader (color.ts) and the functions here, with which Auto
// measures and tests compare. Colors are sRGB, 0 to 1; lightness is 0 (black) to 1 (white). Pure.

export type Triple = readonly [number, number, number];
/** What a shader does where there is no data. With `discard`, the viewer would fill the place from a coarser level, where thin sections are thick. */
export const SEE_THROUGH = '{ emitTransparent(); return; }';
/** ColorDisplay.ground: what lies around the tissue. It says which end levels off, so that the last steps there stay apart and in color */
export const GROUND = { unknown: 0, dark: 1, light: 2 } as const;
/** on a dark ground, from this lightness on, what is brighter levels off up to white: bright fibers keep their color, and white stays white */
const HIGH = 0.7;
/** on a light ground, from this lightness down, what is darker levels off down to black */
const LOW = 0.35;
/** on a light ground, what is this close to white fades to it: glass has no color */
const GLASS = 0.06;
/** Darker than this, a color fades to gray: the last steps of 8 bits have colors by chance. */
const DARK = 0.09;
/** halvings to find the strongest color that the screen can show */
const STEPS = 8;
type Rows = readonly [Triple, Triple, Triple];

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

/** [lightness, and two numbers for the color] */
export const toLightness = (rgb: Triple): Triple => times(OK, each(times(CONES, each(rgb, linear)), Math.cbrt));
/** back to linear red, green, and blue, which may lie outside of 0 to 1 */
const toLinear = (s: Triple): Triple =>
  times(
    CONES_BACK,
    each(times(OK_BACK, s), (x) => x ** 3),
  );
/** the lightness of a color */
export const lightnessOf = (rgb: Triple): number => cut(toLightness(rgb)[0]);

export interface Tone {
  black: number;
  white: number;
  brightness: number;
  contrast: number;
  gamma: number;
  saturation: number;
  ground: number;
}
const isOff = (t: Tone) => t.black === 0 && t.white === 1 && t.brightness === 0 && t.contrast === 1 && t.gamma === 1 && t.saturation === 1;
/** From 0 to `room`, starting as steep as 1, for `x` from 0 to `end`: nothing is cut off. */
const levelled = (x: number, end: number, room: number) => {
  const s = end / room;
  return (x * s * room) / (end + (s - 1) * x);
};
/** where a lightness goes */
function lightTo(l: number, t: Tone): number {
  const to = (v: number) => ((v - t.black) / Math.max(t.white - t.black, 0.002) - 0.5) * t.contrast + 0.5 + t.brightness;
  let x = to(l);
  if (t.ground === GROUND.dark && x > HIGH && to(1) > 1) x = HIGH + levelled(x - HIGH, to(1) - HIGH, 1 - HIGH);
  if (t.ground === GROUND.light && x < LOW && to(0) < 0) x = LOW - levelled(LOW - x, LOW - to(0), LOW);
  return cut(x) ** t.gamma;
}
/**
 * How much stronger a color gets: as the root of the stretch, so that pale tissue does not turn bright, and with the lightness where a pixel gets
 * brighter, so that dim tissue keeps the color it has.
 */
function strongerBy(l: number, light: number, t: Tone): number {
  const stretch = t.contrast / Math.max(t.white - t.black, 0.002);
  const brighter = Math.max(1, light / Math.max(l, DARK));
  const glass = t.ground === GROUND.light ? cut((1 - light) / GLASS) : 1;
  return t.saturation * Math.min(Math.sqrt(stretch) * brighter, Math.max(stretch, brighter)) * glass * cut(l / DARK);
}
/** A color as the shader draws it. `gray`: it is a gray already, and stays one. */
export function toned(rgb: Triple, t: Tone, gray = false): Triple {
  if (isOff(t)) return rgb;
  const s = toLightness(rgb);
  const light = lightTo(s[0], t);
  if (light <= 0 || light >= 1) return [light, light, light];
  const at = (k: number) => toLinear([light, s[1] * k, s[2] * k]);
  const fits = (v: Triple) => Math.min(...v) >= -0.0001 && Math.max(...v) <= 1.0001;
  const strong = gray ? 0 : strongerBy(s[0], light, t);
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
const [H, L] = [num(HIGH), num(LOW)];
const LEVEL_OFF = [
  '  float top = ((1.0 - black) / range - 0.5) * contrast + 0.5 + brightness;',
  '  float low = (-black / range - 0.5) * contrast + 0.5 + brightness;',
  `  if (ground == ${GROUND.dark} && light > ${H} && top > 1.0) light = ${H} + levelled(light - ${H}, top - ${H}, 1.0 - ${H});`,
  `  if (ground == ${GROUND.light} && light < ${L} && low < 0.0) light = ${L} - levelled(${L} - light, ${L} - low, ${L});`,
];
/** The same as toned(), for the shader: `vec3 toned(vec3 v, black, white, brightness, contrast, gamma, saturation, bool gray, int ground)`. */
export const TONED_GLSL: readonly string[] = [
  mat('CONES', CONES),
  mat('OK', OK),
  mat('OK_BACK', OK_BACK),
  mat('CONES_BACK', CONES_BACK),
  'vec3 toLinear(vec3 s) { vec3 c = s * OK_BACK; return (c * c * c) * CONES_BACK; }',
  'vec3 toLightness(vec3 v) {',
  '  v = mix(v / 12.92, pow((v + 0.055) / 1.055, vec3(2.4)), step(0.04045, v));',
  '  return pow(max(v * CONES, 0.0), vec3(1.0 / 3.0)) * OK;',
  '}',
  'bool fits(vec3 v) { return min(v.r, min(v.g, v.b)) >= -0.0001 && max(v.r, max(v.g, v.b)) <= 1.0001; }',
  'float levelled(float x, float end, float room) { float s = end / room; return x * s * room / (end + (s - 1.0) * x); }',
  'vec3 toned(vec3 v, float black, float white, float brightness, float contrast, float gamma, float saturation, bool gray, int ground) {',
  '  // what is at its default is left out, so the stored values stay as they are',
  '  if (black == 0.0 && white == 1.0 && brightness == 0.0 && contrast == 1.0 && gamma == 1.0 && saturation == 1.0) return v;',
  '  vec3 s = toLightness(v);',
  '  float range = max(white - black, 0.002);',
  '  float light = ((s.x - black) / range - 0.5) * contrast + 0.5 + brightness;',
  ...LEVEL_OFF,
  '  light = clamp(light, 0.0, 1.0);',
  '  if (light > 0.0) light = pow(light, gamma);',
  '  if (light <= 0.0 || light >= 1.0) return vec3(light);',
  '  float stretch = contrast / range;',
  `  float brighter = max(1.0, light / max(s.x, ${num(DARK)}));`,
  '  float k = gray ? 0.0 : saturation * min(sqrt(stretch) * brighter, max(stretch, brighter));',
  `  if (ground == ${GROUND.light}) k *= clamp((1.0 - light) / ${num(GLASS)}, 0.0, 1.0);`,
  `  k *= clamp(s.x / ${num(DARK)}, 0.0, 1.0);`,
  '  // the hue stays: a color that the screen cannot show gets weaker, and is not cut off',
  '  v = toLinear(vec3(light, s.yz * k));',
  '  if (!fits(v)) {',
  '    float lo = 0.0;',
  `    for (int i = 0; i < ${STEPS}; i++) { float m = (lo + k) / 2.0; if (fits(toLinear(vec3(light, s.yz * m)))) lo = m; else k = m; }`,
  '    v = toLinear(vec3(light, s.yz * lo));',
  '  }',
  '  v = max(v, 0.0);',
  '  return clamp(mix(12.92 * v, 1.055 * pow(v, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, v)), 0.0, 1.0);',
  '}',
];
