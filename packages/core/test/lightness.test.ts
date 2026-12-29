import { describe, expect, it } from 'vitest';
import { COLOR_DEFAULT, COLOR_SPACES, colorLook, drawnColor, lightnessOf, toLightness, withColorDisplay } from '../src/index.js';

type Rgb = readonly [number, number, number];
const TISSUE: Record<string, Rgb> = { nissl: [0.62, 0.58, 0.75], brown: [0.8, 0.72, 0.62], blue: [0.02, 0.03, 0.05], red: [0.7, 0.2, 0.2] };
const hue = (p: Rgb, space: number) => {
  const [, a, b] = toLightness(p, space);
  return (Math.atan2(b, a) * 180) / Math.PI;
};
const apart = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

describe.each(COLOR_SPACES.map((name, space) => ({ name, space })))('$name', ({ space }) => {
  it('knows black, white, and that gray has no color', () => {
    expect(lightnessOf([0, 0, 0], space)).toBeCloseTo(0, 5);
    expect(lightnessOf([1, 1, 1], space)).toBeCloseTo(1, 4);
    const [, a, b] = toLightness([0.5, 0.5, 0.5], space);
    expect(Math.hypot(a, b)).toBeLessThan(1e-3);
  });
  it('leaves the stored colors as they are at the defaults', () => {
    for (const p of Object.values(TISSUE)) expect(drawnColor(p, { ...COLOR_DEFAULT, space })).toEqual(p);
  });
  it('goes there and back', () => {
    // a brightness too small to see runs through the whole way
    for (const p of Object.values(TISSUE))
      drawnColor(p, { ...COLOR_DEFAULT, space, brightness: 1e-9 }).forEach((v, i) => expect(v).toBeCloseTo(p[i]!, 3));
  });
  it('keeps the hue with strong settings, and stays on the screen', () => {
    for (const p of Object.values(TISSUE)) {
      const l = lightnessOf(p, space);
      const out = drawnColor(p, { ...COLOR_DEFAULT, space, black: l * 0.7, white: Math.min(1, l * 1.2), gamma: 1.6 });
      expect(apart(hue(out, space), hue(p, space))).toBeLessThan(2);
      for (const v of out) expect(v >= 0 && v <= 1).toBe(true);
    }
  });
  it('puts the lightness where the points and gamma say', () => {
    const l = lightnessOf(TISSUE.nissl!, space);
    const d = { ...COLOR_DEFAULT, space, black: 0.4, white: 0.9, gamma: 1.5 };
    expect(lightnessOf(drawnColor(TISSUE.nissl!, d), space)).toBeCloseTo(((l - 0.4) / 0.5) ** 1.5, 2);
  });
  it('draws no strong colors out of the noise of black pixels', () => {
    for (const p of [
      [1, 0, 0],
      [0, 0, 2],
      [0, 1, 0],
      [2, 1, 2],
    ] as Rgb[])
      for (const brightness of [0.05, 0.2]) {
        const out = drawnColor(p.map((v) => v / 255) as unknown as Rgb, { ...COLOR_DEFAULT, space, brightness });
        expect((Math.max(...out) - Math.min(...out)) * 255, `${p} ${brightness} ${out.map((v) => Math.round(v * 255))}`).toBeLessThan(26);
      }
  });
  it('makes gray of one color, and its negative', () => {
    const out = drawnColor(TISSUE.red!, { ...COLOR_DEFAULT, space, gray: 1, invert: 1 });
    out.forEach((v) => expect(v).toBeCloseTo(0.3, 5));
    const [r, g, b] = drawnColor(TISSUE.red!, { ...COLOR_DEFAULT, space, saturation: 0 });
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(0.003);
  });
});

describe('the two mappings', () => {
  const shades = (n: number, rgb: Rgb, f: number) =>
    Array.from({ length: n }, (_, i) => rgb.map((c) => 255 * c * (f + ((1 - f) * i) / (n - 1))) as [number, number, number]);
  const all = [...shades(9000, [0.92, 0.92, 0.92], 0.98), ...shades(6000, TISSUE.nissl!, 0.8)];
  const data = [0, 1, 2].flatMap((c) => all.map((p) => p[c]!));
  it('Auto holds the black point back in the gentler one', () => {
    const lab = colorLook(data, all.length, 255)!;
    const ok = colorLook(data, all.length, 255, 0, undefined, 1)!;
    expect(ok.black).toBeLessThanOrEqual(ok.white / 2 + 1e-9);
    expect(lab.black / lab.white).toBeGreaterThan(ok.black / ok.white);
    expect(lab.of).toBe('tissue');
  });
  it('the choice is saved only with settings that it acts on', () => {
    expect(withColorDisplay({}, { space: 1 })).toEqual({});
    expect(withColorDisplay({}, { space: 1, black: 0.2 })).toEqual({ space: 1, black: 0.2 });
    expect(withColorDisplay({ space: 1, black: 0.2 }, { black: 0 })).toEqual({});
  });
});
