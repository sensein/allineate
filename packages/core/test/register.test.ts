// Aligning two pictures by software (issue #654), on made-up pictures whose answer is known. The WebGPU version is compared with this one in
// a browser: tests/browser/align_auto.mjs.
import { describe, expect, it } from 'vitest';
import { fitOnCpu, scores } from '../src/register/cpu.js';
import { smaller, STILL, type Pair, type Six } from '../src/register/pair.js';
import { answer, picture, worst } from './fixtures/pictures.js';

const [W, H] = [384, 320];
/** 5 degrees, 3 % longer, 2 % shorter, moved by some pixels */
const KNOWN: Six = answer(5, 1.03, 0.98, 0.05, -0.04);
const pair = (given: Partial<Parameters<typeof picture>[2]> = {}): Pair => ({
  w: W,
  h: H,
  mw: W,
  mh: H,
  layers: [{ fixed: picture(W, H, {}), moving: picture(W, H, { place: KNOWN, ...given }) }],
});

describe('fitOnCpu', () => {
  it('finds a turn, a stretch and a move', () => {
    const p = pair();
    const found = fitOnCpu(p);
    expect(worst(STILL, KNOWN, p)).toBeGreaterThan(20);
    expect(worst(found, KNOWN, p)).toBeLessThan(1);
    const [before, after] = scores(p, [STILL, found]);
    expect(after!.score).toBeGreaterThan(before!.score + 0.2);
  });
  it('finds it in another contrast, dark where the first one is bright', () => {
    const p = pair({ other: true });
    expect(worst(fitOnCpu(p), KNOWN, p)).toBeLessThan(1.5);
  });
  it('finds it for pictures of different size', () => {
    const [mw, mh] = [512, 300];
    const p = { ...pair(), mw, mh, layers: [{ fixed: picture(W, H, {}), moving: picture(mw, mh, { place: KNOWN }) }] };
    expect(worst(fitOnCpu(p), KNOWN, p)).toBeLessThan(1.5);
  });
  it('leaves out a gap in the data, which would pull it away', () => {
    const p = pair();
    const l = p.layers[0]!;
    const mask = new Float32Array(W * H).fill(1);
    for (let y = 140; y < 185; y++) for (let x = 0; x < W; x++) l.moving[y * W + x] = mask[y * W + x] = 0;
    const with_ = worst(fitOnCpu({ ...p, layers: [{ ...l, movingMask: mask }] }), KNOWN, p);
    expect(with_).toBeLessThan(1.5);
    expect(with_).toBeLessThan(worst(fitOnCpu(p), KNOWN, p));
  });
  it('shares one transform among several layers', () => {
    const p = pair();
    const q = { ...p, layers: [...p.layers, ...pair({ other: true }).layers] };
    expect(worst(fitOnCpu(q), KNOWN, q)).toBeLessThan(1);
  });
  it('starts from a given place, and says how far it is', () => {
    const p = pair();
    const told: number[] = [];
    const found = fitOnCpu(p, answer(4, 1, 1, 0.03, -0.02), undefined, (d) => told.push(d));
    expect(worst(found, KNOWN, p)).toBeLessThan(1);
    expect(told.at(-1)).toBe(1);
    expect([...told].sort((a, b) => a - b)).toEqual(told);
  });
});
describe('smaller', () => {
  it('is a mean over the data only', () => {
    const v = new Float32Array(64 * 64).fill(3);
    const mask = new Float32Array(64 * 64).fill(1);
    for (let i = 0; i < 64 * 20; i++) [v[i], mask[i]] = [100, 0];
    const s = smaller(v, mask, 64, 64, 4);
    expect([s.w, s.h]).toEqual([16, 16]);
    s.v.forEach((x, i) => expect(s.m[i]! > 0.05 ? x : 3).toBeCloseTo(3, 4));
    expect(s.m[0]).toBeCloseTo(0, 6);
    expect(s.m[255]).toBeCloseTo(1, 6);
  });
});
