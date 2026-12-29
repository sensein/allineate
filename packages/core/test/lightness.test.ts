import { describe, expect, it } from 'vitest';
import { COLOR_DEFAULT, drawnColor, GROUND, lightnessOf, toLightness, withColorDisplay } from '../src/index.js';

type Rgb = readonly [number, number, number];
const TISSUE: Record<string, Rgb> = { nissl: [0.62, 0.58, 0.75], brown: [0.8, 0.72, 0.62], blue: [0.02, 0.03, 0.05], red: [0.7, 0.2, 0.2] };
const hue = (p: Rgb) => {
  const [, a, b] = toLightness(p);
  return (Math.atan2(b, a) * 180) / Math.PI;
};
const apart = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

describe('lightness (OKLab)', () => {
  it('knows black, white, and that gray has no color', () => {
    expect(lightnessOf([0, 0, 0])).toBeCloseTo(0, 5);
    expect(lightnessOf([1, 1, 1])).toBeCloseTo(1, 4);
    const [, a, b] = toLightness([0.5, 0.5, 0.5]);
    expect(Math.hypot(a, b)).toBeLessThan(1e-3);
  });
  it('leaves the stored colors as they are at the defaults', () => {
    for (const p of Object.values(TISSUE)) expect(drawnColor(p, { ...COLOR_DEFAULT })).toEqual(p);
  });
  it('goes there and back', () => {
    // a brightness too small to see runs through the whole way
    for (const p of Object.values(TISSUE))
      drawnColor(p, { ...COLOR_DEFAULT, brightness: 1e-9 }).forEach((v, i) => expect(v).toBeCloseTo(p[i]!, 3));
  });
  it('keeps the hue with strong settings, and stays on the screen', () => {
    for (const p of Object.values(TISSUE)) {
      const l = lightnessOf(p);
      const out = drawnColor(p, { ...COLOR_DEFAULT, black: l * 0.7, white: Math.min(1, l * 1.2), gamma: 1.6 });
      expect(apart(hue(out), hue(p))).toBeLessThan(2);
      for (const v of out) expect(v >= 0 && v <= 1).toBe(true);
    }
  });
  it('puts the lightness where the points and gamma say', () => {
    const l = lightnessOf(TISSUE.nissl!);
    const d = { ...COLOR_DEFAULT, black: 0.4, white: 0.9, gamma: 1.5 };
    expect(lightnessOf(drawnColor(TISSUE.nissl!, d))).toBeCloseTo(((l - 0.4) / 0.5) ** 1.5, 2);
  });
  it('draws no strong colors out of the noise of black pixels', () => {
    for (const p of [
      [1, 0, 0],
      [0, 0, 2],
      [0, 1, 0],
      [2, 1, 2],
    ] as Rgb[])
      for (const brightness of [0.05, 0.2]) {
        const out = drawnColor(p.map((v) => v / 255) as unknown as Rgb, { ...COLOR_DEFAULT, brightness });
        expect((Math.max(...out) - Math.min(...out)) * 255, `${p} ${brightness} ${out.map((v) => Math.round(v * 255))}`).toBeLessThan(26);
      }
  });
  it('makes gray of one color, and its negative', () => {
    const out = drawnColor(TISSUE.red!, { ...COLOR_DEFAULT, gray: 1, invert: 1 });
    out.forEach((v) => expect(v).toBeCloseTo(0.3, 5));
    const [r, g, b] = drawnColor(TISSUE.red!, { ...COLOR_DEFAULT, saturation: 0 });
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(0.003);
  });
});

describe('the ground around the tissue', () => {
  const fiber: Rgb = [0.6, 0.55, 0.3];
  const dim = { ...COLOR_DEFAULT, black: 0.055, white: 0.396 };
  it('keeps the color of what is much brighter than the white point, on a dark ground', () => {
    expect(drawnColor(fiber, dim)).toEqual([1, 1, 1]);
    const [r, g, b] = drawnColor(fiber, { ...dim, ground: GROUND.dark });
    expect(r - b).toBeGreaterThan(0.15);
    expect(g - b).toBeGreaterThan(0.15);
    for (const v of drawnColor([1, 1, 1], { ...dim, ground: GROUND.dark })) expect(v).toBeCloseTo(1, 3);
  });
  it('keeps what is much darker than the black point off black, on a light ground; glass is white', () => {
    const pale = { ...COLOR_DEFAULT, black: 0.52, white: 0.86, ground: GROUND.light };
    const [ink, darker] = [drawnColor([0.3, 0.25, 0.4], pale), drawnColor([0.2, 0.15, 0.3], pale)].map((q) => lightnessOf(q)) as [
      number,
      number,
    ];
    expect(ink).toBeGreaterThan(darker);
    expect(darker).toBeGreaterThan(0.05);
    for (const v of drawnColor([0, 0, 0], pale)) expect(v).toBeCloseTo(0, 3);
    expect(drawnColor([0.85, 0.84, 0.84], pale)).toEqual([1, 1, 1]);
  });
  it('is saved only with settings that it acts on', () => {
    expect(withColorDisplay({}, { ground: 1 })).toEqual({});
    expect(withColorDisplay({}, { ground: 1, black: 0.2 })).toEqual({ ground: 1, black: 0.2 });
    expect(withColorDisplay({ ground: 1, black: 0.2 }, { black: 0 })).toEqual({});
  });
});
