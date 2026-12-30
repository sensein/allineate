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
  drawnColor,
  lightnessOf,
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
    expect(ownFileShader(colorShader(false, false, true))).toBe(colorShader(false, false, true));
    expect(colorShader(false, false, true)).toContain('if (v == vec3(0.0)) { emitTransparent(); return; }');
    expect(colorShader(false)).not.toContain('emitTransparent');
    expect(ownFileShader(colorShader(true).replace('1.0 - v', 'v'))).toBeNull();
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
  it('stretches pale tissue on glass by one amount, and the glass is white', () => {
    const r = colorLook(pixels(...glass, ...shades(6000, [200, 188, 204], 0.96)), 15000, 255)!;
    expect(r).toMatchObject({ of: 'tissue', ground: 2, gamma: 1 });
    expect(1 / (r.white - r.black)).toBeCloseTo(2.94, 1);
    expect(drawnColor([228 / 255, 228 / 255, 228 / 255], { ...COLOR_DEFAULT, ...r })).toEqual([1, 1, 1]);
  });
  it('stretches dark tissue on glass less', () => {
    const r = colorLook(pixels(...glass, ...shades(6000, [110, 70, 130])), 15000, 255)!;
    expect(1 / (r.white - r.black)).toBeLessThan(1.5);
    expect(1 / (r.white - r.black)).toBeGreaterThanOrEqual(1);
  });
  it('takes neither black nor white around a scan for the image', () => {
    const image = [...glass, ...shades(6000, [150, 120, 160])];
    const alone = colorLook(pixels(...image), 15000, 255)!;
    expect(colorLook(pixels([5000, [0, 0, 0]], ...image, [5000, [255, 255, 255]]), 25000, 255)).toEqual(alone);
  });
  it('stretches a faint stain more, so that it does not vanish', () => {
    const r = colorLook(pixels(...glass, ...shades(6000, [214, 208, 216], 0.98)), 15000, 255)!;
    expect(1 / (r.white - r.black)).toBeGreaterThan(3.5);
    expect(1 / (r.white - r.black)).toBeLessThanOrEqual(6.01);
  });
  it('does not take pale tissue for the glass, also when there is more of it', () => {
    const pale = shades(20000, [204, 202, 205], 0.99);
    const r = colorLook(pixels(...glass, ...pale, ...shades(9000, [190, 180, 195], 0.97)), 38000, 255)!;
    expect(r.white).toBeGreaterThan(lightnessOf([215 / 255, 215 / 255, 215 / 255]));
  });
  it.each([
    ['a faint stain', [200, 188, 204], 0.96],
    ['a nearly gray stain', [190, 188, 190], 0.9],
    ['a dark stain', [90, 60, 110], 0.7],
  ] as const)('knows clean white glass: %s', (_, stain, f) => {
    for (const white of [255, 252]) {
      const r = colorLook(pixels([9000, [white, white, white]], ...shades(6000, stain, f)), 15000, 255)!;
      expect(r).toMatchObject({ of: 'tissue', ground: 2 });
      expect(r.white).toBeGreaterThan(0.98);
    }
  });
  it('does not take a white border around dark field, or a narrow one around a photo, for glass', () => {
    const slide = [...shades(7000, [4, 4, 5], 0.8), ...shades(3000, [20, 24, 36], 0.9)];
    const alone = colorLook(pixels(...slide), 10000, 255)!;
    expect(alone.ground).toBe(1);
    expect(colorLook(pixels(...slide, [6000, [255, 255, 255]]), 16000, 255)).toEqual(alone);
    const photo = [...shades(5000, [70, 72, 74], 0.8), ...shades(8000, [225, 205, 180], 0.85)];
    expect(colorLook(pixels(...photo, [1000, [255, 255, 255]]), 14000, 255)!.of).toBe('stored');
  });
  it.each([2, 4, 6, 8])('knows glass with noise of %i', (sd) => {
    // a bell curve of gray around 225
    const noisy = Array.from({ length: 61 }, (_, i): [number, readonly [number, number, number]] => {
      const d = (i - 30) / 10;
      const v = Math.min(250, 225 + d * sd);
      return [Math.max(1, Math.round(360 * Math.exp(-(d * d) / 2))), [v, v, v]];
    });
    const image = pixels(...noisy, ...shades(6000, [185, 170, 190], 0.95));
    const r = colorLook(image, image.length / 3, 255)!;
    expect(r).toMatchObject({ of: 'tissue', ground: 2 });
    expect(Math.abs(r.white - lightnessOf([225 / 255, 225 / 255, 225 / 255]))).toBeLessThan(0.03);
  });
  it('knows glass with a tint, and under a dim lamp', () => {
    const stained = (light: readonly [number, number, number]) => {
      const by = (rgb: readonly [number, number, number]) => rgb.map((v, i) => (v * light[i]!) / 255) as [number, number, number];
      return pixels(...shades(9000, by([230, 230, 230]), 0.985), ...shades(6000, by([190, 175, 200]), 0.95));
    };
    for (const light of [
      [255, 240, 200],
      [130, 130, 130],
      [150, 140, 110],
    ] as const) {
      const r = colorLook(stained(light), 15000, 255)!;
      expect(r).toMatchObject({ of: 'tissue', ground: 2 });
      expect(1 / (r.white - r.black)).toBeGreaterThan(1.8);
    }
  });
  it('knows gray glass beside very faint tissue, with white parts that were not scanned', () => {
    const faint = Array.from({ length: 24 }, (_, i): [number, readonly [number, number, number]] => [330, [203 - i, 198 - i, 200 - i]]);
    const r = colorLook(pixels([4000, [255, 255, 255]], [3000, [207, 201, 204]], ...faint), 14920, 255)!;
    expect(r).toMatchObject({ of: 'tissue', ground: 2 });
    expect(r.white).toBeLessThan(0.87);
  });
  it('takes no light tissue, and no slab on a table, for glass', () => {
    // a bell curve around a color
    const bell = (n: number, rgb: readonly [number, number, number], sd: number) =>
      Array.from({ length: 61 }, (_, i): [number, readonly [number, number, number]] => {
        const d = (i - 30) / 10;
        return [Math.max(1, Math.round(n * 0.04 * Math.exp(-(d * d) / 2))), rgb.map((v) => v + d * sd) as [number, number, number]];
      });
    const table = shades(6000, [60, 60, 62], 0.95);
    for (const parts of [
      ...[3, 5, 8, 12].map((sd) => bell(15000, [186, 184, 186], sd)),
      ...[3, 5, 8].map((sd) => bell(15000, [190, 170, 205], sd)),
      ...[3, 6, 14].map((sd) => [...table, ...bell(9000, [200, 198, 196], sd)]),
    ]) {
      const image = pixels(...parts);
      expect(colorLook(image, image.length / 3, 255)!.of).toBe('stored');
    }
  });
  it('does not make a stain with dark and pale parts black', () => {
    const r = colorLook(pixels(...glass, ...shades(5000, [215, 200, 170], 0.9), ...shades(1000, [120, 80, 30], 0.8)), 15000, 255)!;
    const dark = drawnColor([110 / 255, 73 / 255, 27 / 255], { ...COLOR_DEFAULT, ...r });
    expect(lightnessOf(dark)).toBeGreaterThan(0.25);
  });
  it('says nothing about a view of the dark ground, and does not make tissue of its noise', () => {
    const [ground, tissue] = [shades(7000, [4, 4, 5], 0.8), shades(3000, [16, 20, 34], 0.9)];
    const all = pixels(...ground, ...tissue);
    expect(colorLook(pixels(...ground), 7000, 255, 0, { data: all, n: 10000 })).toBeNull();
    const r = colorLook(pixels(...shades(9000, [5, 5, 5], 0.6)), 9000, 255)!;
    expect(1 / (r.white - r.black)).toBeLessThanOrEqual(8.01);
  });
  it('leaves a photo of light tissue on a dark grid as it is', () => {
    const grid: typeof glass = [...shades(5000, [70, 72, 74], 0.8), ...shades(1500, [175, 175, 175], 0.97)];
    expect(colorLook(pixels(...grid, ...shades(8000, [225, 205, 180], 0.85)), 14500, 255)).toMatchObject({
      black: 0,
      white: 1,
      gamma: 1,
      of: 'stored',
    });
  });
  it('lifts dim tissue clear of a dark ground, and by the same distance whatever it is', () => {
    for (const tissue of [
      [8, 10, 18],
      [16, 20, 34],
      [40, 45, 60],
    ] as const) {
      const r = colorLook(pixels(...shades(7000, [4, 4, 5], 0.9), ...shades(3000, tissue, 0.9)), 10000, 255)!;
      expect(r.ground).toBe(1);
      const p = tissue.map((v) => (v * 0.95) / 255) as unknown as readonly [number, number, number];
      expect(Math.abs(lightnessOf(drawnColor(p, { ...COLOR_DEFAULT, ...r })) - 0.41)).toBeLessThan(0.05);
    }
  });
  it('leaves an image that is bright enough as it is', () => {
    const r = colorLook(pixels(...shades(7000, [2, 2, 2], 0.9), ...shades(3000, [120, 130, 160], 0.9)), 10000, 255)!;
    expect(r).toMatchObject({ black: 0, white: 1, gamma: 1, of: 'stored' });
  });
  it('reads one color when one is shown', () => {
    const r = colorLook(pixels(...shades(7000, [5, 5, 5]), ...shades(3000, [200, 20, 10], 0.4)), 10000, 255, 2)!;
    expect(r.white).toBeLessThan(lightnessOf([25 / 255, 25 / 255, 25 / 255]));
  });
  it('says nothing about an empty image', () => {
    expect(colorLook([], 0, 255)).toBeNull();
    expect(colorLook(pixels([5000, [0, 0, 0]]), 5000, 255)).toBeNull();
    expect(colorLook(pixels([5000, [255, 255, 255]]), 5000, 255)).toBeNull();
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
