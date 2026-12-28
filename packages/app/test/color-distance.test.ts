// The colors that a person chooses from can be told apart, also with color blindness: Machado, Oliveira and Fernandes 2009 at full severity,
// and the distance in CAM02-UCS (Luo, Cui and Li 2006). About 1 is the smallest difference seen side by side; far from each other in an
// image it takes much more.
import { describe, expect, it } from 'vitest';
import { colorName, DISTINCT_COLORS } from '../src/channels.js';

type V = [number, number, number];
type M = [V, V, V];
const mul = (m: M, v: V): V => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) as V;
const each = (v: V, f: (x: number) => number): V => v.map(f) as V;

const SIGHT: Record<string, M> = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
}; // prettier-ignore
const XYZ: M = [[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]]; // prettier-ignore
const CAT02: M = [[0.7328, 0.4296, -0.1624], [-0.7036, 1.6975, 0.0061], [0.003, 0.0136, 0.9834]]; // prettier-ignore
/** from CAT02 over XYZ to the cones of Hunt, Pointer and Estevez */
const HPE: M = [
  [0.740979, 0.218025, 0.041006],
  [0.285353, 0.624201, 0.090446],
  [-0.009628, -0.005698, 1.015326],
];
/** light of the surround and the background, as the standard of sRGB has them */
const [LA, YB, F, C, NC] = [64 / Math.PI / 5, 20, 1, 0.69, 1];
const WHITE: V = [95.047, 100, 108.883];

const linear = (hex: string): V =>
  each([1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as V, (c) =>
    c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
/** J', a', b' of XYZ from 0 to 100 (CIECAM02) */
function ucs(xyz: V): V {
  const k = 1 / (5 * LA + 1);
  const FL = 0.2 * k ** 4 * 5 * LA + 0.1 * (1 - k ** 4) ** 2 * (5 * LA) ** (1 / 3);
  const n = YB / WHITE[1];
  const [z, nbb] = [1.48 + Math.sqrt(n), 0.725 * n ** -0.2];
  const D = F * (1 - (1 / 3.6) * Math.exp((-LA - 42) / 92));
  const white = mul(CAT02, WHITE);
  const cones = (v: V): V => {
    const rgb = mul(CAT02, v).map((x, i) => x * ((WHITE[1] * D) / white[i]! + 1 - D)) as V;
    return each(mul(HPE, rgb), (x) => {
      const t = ((FL * Math.abs(x)) / 100) ** 0.42;
      return (Math.sign(x) * 400 * t) / (t + 27.13) + 0.1;
    });
  };
  const light = ([r, g, b]: V) => (2 * r + g + b / 20 - 0.305) * nbb;
  const [r, g, b] = cones(xyz);
  const [p, q] = [r - (12 * g) / 11 + b / 11, (r + g - 2 * b) / 9];
  const h = Math.atan2(q, p);
  const J = 100 * (light([r, g, b]) / light(cones(WHITE))) ** (C * z);
  const et = (Math.cos(h + 2) + 3.8) / 4;
  const t = ((50000 / 13) * NC * nbb * et * Math.hypot(p, q)) / (r + g + (21 * b) / 20);
  const colorful = t ** 0.9 * Math.sqrt(J / 100) * (1.64 - 0.29 ** n) ** 0.73 * FL ** 0.25;
  const m = Math.log(1 + 0.0228 * colorful) / 0.0228;
  return [(1.7 * J) / (1 + 0.007 * J), m * Math.cos(h), m * Math.sin(h)];
}
function apart(a: string, b: string, sight: string): number {
  const [p, q] = [a, b].map((c) => {
    const seen = each(mul(SIGHT[sight]!, linear(c)), (x) => Math.min(1, Math.max(0, x)));
    return ucs(each(mul(XYZ, seen), (x) => 100 * x));
  }) as [V, V];
  return Math.hypot(...p.map((x, i) => x - q[i]!));
}
const pairs = DISTINCT_COLORS.flatMap((a, i) => DISTINCT_COLORS.slice(i + 1).map((b) => [a, b] as const));

describe('the colors to choose from', () => {
  it('the distances are those of a program that others use (colorspacious 1.1.2)', () => {
    const known: [string, string, string, number][] = [
      ['#ffe14a', '#4be06b', 'normal', 28.9],
      ['#ffe14a', '#4be06b', 'protan', 8.8],
      ['#ffe14a', '#4be06b', 'deutan', 15.9],
      ['#00b48a', '#56b4e9', 'tritan', 7.1],
    ];
    for (const [a, b, sight, d] of known) expect(Math.abs(apart(a, b, sight) - d)).toBeLessThan(0.15);
  });
  it.each(['normal', 'protan', 'deutan'])('can all be told apart: %s', (sight) => {
    for (const [a, b] of pairs) expect(apart(a, b, sight), `${colorName(a)} and ${colorName(b)}`).toBeGreaterThan(19.9);
  });
  it('with tritanopia only teal and sky blue are close', () => {
    const close = pairs.filter(([a, b]) => apart(a, b, 'tritan') < 20).map((p) => p.map(colorName));
    expect(close).toEqual([['Teal', 'Sky blue']]);
  });
  it('are bright enough on black, and each has its own name', () => {
    for (const c of DISTINCT_COLORS) expect(ucs(each(mul(XYZ, linear(c)), (x) => 100 * x))[0]).toBeGreaterThan(40);
    const names = DISTINCT_COLORS.map(colorName);
    expect(new Set(names).size).toBe(DISTINCT_COLORS.length);
    expect(names.some((n) => n.startsWith('#'))).toBe(false);
    expect(colorName('#123456')).toBe('#123456');
  });
});
