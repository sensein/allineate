import { describe, expect, it } from 'vitest';
import {
  COLOR_DEFAULT,
  COLOR_SETS,
  colorDisplay,
  colorLook,
  colorSetName,
  colorSetOf,
  colorShader,
  contrastPerPart,
  contrastsOf,
  fileShader,
  isAsStored,
  isColorShader,
  ownFileShader,
  sanitizeState,
  withColorDisplay,
  type SanitizeContext,
  type VolumeInfo,
} from '../src/index.js';

const stack = (...contrasts: (string | undefined)[]): Pick<VolumeInfo, 'planes' | 'size' | 'shape'> => ({
  size: [contrasts.length, 10, 10],
  shape: 'sections',
  planes: contrasts.map((contrast) => (contrast === undefined ? {} : { contrast })),
});
/** n pixels of one color after those of another, channels one after the other */
const pixels = (...runs: [number, readonly [number, number, number]][]) =>
  [0, 1, 2].flatMap((c) => runs.flatMap(([n, rgb]) => Array<number>(n).fill(rgb[c]!)));

describe('the shader of a color image', () => {
  it('is one that the page writes, for one image and for a stack', () => {
    for (const s of [false, true]) {
      expect(isColorShader(colorShader(s))).toBe(true);
      expect(ownFileShader(fileShader(3, true, s))).toBe(colorShader(s));
    }
    expect(ownFileShader(colorShader(true).replace('1.0 - v', 'v'))).toBeNull();
  });
  it('takes that of an older link for its own of today, and gives back its own text', () => {
    for (const s of [false, true]) {
      const old = colorShader(s).replace('color image v2', 'color image v1');
      expect(isColorShader(old)).toBe(false);
      expect(ownFileShader(old)).toBe(colorShader(s));
      expect(ownFileShader(`${old}\nvoid other() {}`)).toBe(colorShader(s));
    }
  });
  it('has every control once, and a set per contrast for a stack', () => {
    const names = (s: string) => [...s.matchAll(/^#uicontrol \w+ (\w+) /gm)].map((m) => m[1]);
    expect(names(colorShader(false))).toEqual(Object.keys(COLOR_DEFAULT));
    const all = names(colorShader(true));
    expect(all).toHaveLength(1 + COLOR_SETS * Object.keys(COLOR_DEFAULT).length);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('settings per contrast', () => {
  it('counts the contrasts in the order of the planes', () => {
    const v = stack('BF', 'DF', 'BF', undefined);
    expect(contrastsOf(v)).toEqual(['BF', 'DF', '']);
    expect([0, 1, 2, 3].map((z) => colorSetOf(v, z))).toEqual([0, 1, 0, 2]);
    expect([0, 1, 2].map((s) => colorSetName(v, s))).toEqual(['BF', 'DF', 'no contrast given']);
    expect(colorSetName(stack('BF', 'BF'), 0)).toBe('');
  });
  it('tells bright and dark field of one stain apart by the file name', () => {
    const planes = ['a_stain-FS_BF.ome.zarr', 'a_stain-FS_DF.ome.zarr'].map((name) => ({ name, contrast: 'FS' }));
    expect(contrastsOf({ ...stack('', ''), planes })).toEqual(['FS BF', 'FS DF']);
    const words = [
      { name: 'a_BF.tif', contrast: 'brightfield' },
      { name: 'a_DF.tif', contrast: 'darkfield' },
    ];
    expect(contrastsOf({ ...stack('', ''), planes: words })).toEqual(['brightfield', 'darkfield']);
  });
  it('lets the contrasts beyond the last set share it', () => {
    const v = stack('a', 'b', 'c', 'd', 'e');
    expect(colorSetOf(v, 4)).toBe(3);
    expect(colorSetName(v, 3)).toBe('d, e');
  });
  it('changes one set and leaves the others', () => {
    let c: Record<string, unknown> = withColorDisplay({ set: 1 }, { black: 0.1 }, 0);
    c = withColorDisplay(c, { white: 0.31234, gray: 2, invert: 1 }, 1);
    expect(c).toEqual({ set: 1, black: 0.1, white_1: 0.312, gray_1: 2, invert_1: 1 });
    expect(colorDisplay(c, 1)).toEqual({ ...COLOR_DEFAULT, white: 0.312, gray: 2, invert: 1 });
    expect(withColorDisplay(c, null, 1)).toEqual({ set: 1, black: 0.1 });
  });
  it('keeps values in their range and ignores what is not a number', () => {
    expect(colorDisplay({ gamma: 99, black: 'x', white: NaN })).toEqual({ ...COLOR_DEFAULT, gamma: 3 });
    expect(isAsStored(colorDisplay({}))).toBe(true);
    expect(isAsStored(colorDisplay({ gamma: 2 }))).toBe(false);
  });
  it('comes through a link', () => {
    const shaderControls = { set: 1, black: 0.1, white_1: 0.3 };
    const ids = new Set(['08a53cc6-e442-479a-9ef0-bfb6308e9125']);
    const ctx = {
      origin: 'link',
      site: 'https://sensein.group/allineate/',
      zarrIds: ids,
      stains: new Set(),
      models: new Set(),
    } as SanitizeContext;
    const url = 'zarr://https://dandiarchive.s3.amazonaws.com/zarr/08a53cc6-e442-479a-9ef0-bfb6308e9125/';
    const state = {
      crossSectionBackgroundColor: '#ffffff',
      layers: [{ type: 'image', name: 'image', source: url, shader: colorShader(true), shaderControls }],
    };
    const out = JSON.stringify(sanitizeState(state, ctx));
    expect(out).toContain('"white_1":0.3');
    expect(out).toContain('"crossSectionBackgroundColor":"#ffffff"');
  });
});

describe('automatic black point, white point and gamma', () => {
  /** pixels of one color, from `f` times as bright to as given */
  const shades = (n: number, rgb: readonly [number, number, number], f = 0.6): [number, readonly [number, number, number]][] =>
    Array.from({ length: 100 }, (_, i) => {
      const k = f + ((1 - f) * i) / 99;
      return [n / 100, [rgb[0] * k, rgb[1] * k, rgb[2] * k]];
    });
  const glass = shades(9000, [230, 230, 230], 0.98);
  it('spreads the tissue over the grays, and the glass is white', () => {
    const r = colorLook(pixels(...glass, ...shades(6000, [150, 120, 160])), 15000, 255)!;
    expect(r.of).toBe('tissue');
    expect(r.white).toBeLessThan(200 / 255);
    expect(r.white).toBeGreaterThan(115 / 255);
    expect(r.black).toBeLessThan(85 / 255);
  });
  it('takes neither black nor white around a scan for the image', () => {
    const image = [...glass, ...shades(6000, [150, 120, 160])];
    const alone = colorLook(pixels(...image), 15000, 255)!;
    expect(colorLook(pixels([5000, [0, 0, 0]], ...image, [5000, [255, 255, 255]]), 25000, 255)).toEqual(alone);
  });
  it('stretches a dark image to its brightest tissue', () => {
    const r = colorLook(pixels(...shades(7000, [5, 5, 5]), ...shades(3000, [40, 20, 10], 0.4)), 10000, 255)!;
    expect(r.white).toBeLessThan(30 / 255); // the brightness of the brightest tissue, not its red
  });
  it('reads one color when one is shown', () => {
    const r = colorLook(pixels(...shades(7000, [5, 5, 5]), ...shades(3000, [200, 20, 10], 0.4)), 10000, 255, 2)!;
    expect(r.white).toBeLessThan(25 / 255);
  });
  it('says nothing about an empty image', () => {
    expect(colorLook([], 0, 255)).toBeNull();
    expect(colorLook(pixels([5000, [0, 0, 0]]), 5000, 255)).toBeNull();
    expect(colorLook(pixels([5000, [255, 255, 255]]), 5000, 255)).toBeNull();
  });
  it('takes the range that is shown now into account', () => {
    const v = pixels(...shades(7000, [5, 5, 5]), ...shades(3000, [40, 20, 10], 0.4));
    const { of, ...best } = colorLook(v, 10000, 255)!;
    expect(colorLook(v, 10000, 255, 0, undefined, { black: 0, white: 1, gamma: 1 })).toEqual({ of, ...best });
    expect(colorLook(v, 10000, 255, 0, undefined, best)).toEqual({ of, ...best }); // pressed twice
  });
});

describe('slides side by side', () => {
  it('gives each slide the set of its contrast, and follows the values', () => {
    const state = new Map([
      ['set', { trackable: { value: 0 } }],
      ['black', { trackable: { value: 0.1 } }],
    ]);
    const controls = { state, controls: 'kept' };
    const [a, b] = [{}, {}];
    const renderLayers = [
      { multiscaleSource: b, shaderControlState: controls },
      { multiscaleSource: a, shaderControlState: controls },
      { shaderControlState: controls },
    ];
    const layer = { layer: { renderLayers } } as never;
    contrastPerPart(layer, [a, b], (part) => part);
    const now = renderLayers.map((r) => r.shaderControlState);
    expect(now.map((c) => c.state.get('set')!.trackable.value)).toEqual([1, 0, 0]);
    expect(now[2]).toBe(controls);
    expect(now[0]!.controls).toBe('kept');
    state.get('black')!.trackable.value = 0.2;
    expect(now[0]!.state.get('black')!.trackable.value).toBe(0.2);
    contrastPerPart(layer, [a, b], (part) => part);
    expect(renderLayers[0]!.shaderControlState).toBe(now[0]);
    contrastPerPart(layer, [a, b], () => 2);
    expect(renderLayers[0]!.shaderControlState.state.get('set')!.trackable.value).toBe(2);
    expect(Object.getPrototypeOf(renderLayers[0]!.shaderControlState)).toBe(controls);
  });
});
