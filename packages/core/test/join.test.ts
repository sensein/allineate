// Strips of a slab at corrected places (packages/core/src/join.ts, Slab.joined in demo/zarr.js), issue #295: one made-up tissue is
// imaged by three strips that lie elsewhere than stated. Joined, the slab must show that tissue without a break or a double.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Slab, Zarr } from '@legacy/zarr.js';
import {
  Joins,
  StripJoin,
  checkSlabId,
  imageSource,
  joinOf,
  parseSlabId,
  slabVolumeId,
  type JoinAsset,
  type JoinTable,
  type SeamRow,
} from '../src/index.js';

const id = (k: number) => `00000000-0000-4000-8000-00000000000${k}`;
const SHAPE = [64, 512, 256] as const;
const STEP = 460; // stated rows from strip to strip
const ADD = [
  [16, -4, -16],
  [10, 2, -12],
] as const;
/** true place of each strip */
const TRUE = [
  [0, 0, 0],
  [16, STEP - 4, -16],
  [26, 2 * STEP - 2, -28],
] as const;
/** the tissue at its true place: every voxel its own value */
const tissue = (z: number, y: number, x: number) => 200 + ((((z * 7919 + y * 104729 + x * 1299709) % 50021) + 50021) % 50021);
const rows: SeamRow[] = [
  [1, 2, ...ADD[0], 480, 1, 0, 0],
  [2, 3, ...ADD[1], 490, 2, 0, 0],
];
const assets: JoinAsset[] = [0, 1, 2].map((k) => ({ zarr: id(k), sub: 'S', session: 't', sample: '1', stain: 'YO', chunk: k + 1 }));
const table: JoinTable = { v: 1, joins: { 'S/t/1/YO': rows } };

async function slabOf(value: (strip: number, z: number, y: number, x: number) => number, levels = 1): Promise<Slab> {
  const s = new Slab([0, 1, 2].map(id));
  s.members = [0, 1, 2].map((i) => {
    const z = new Zarr(id(i));
    z.levels = Array.from({ length: levels }, (_, l) => ({
      path: String(l),
      shape: SHAPE.map((v) => v >> l),
      chunks: [16, 16, 16],
      sp: [2, 4, 2].map((v) => v * 2 ** l),
      tr: [0, i * STEP * 4, 0],
    }));
    z.top = levels - 1;
    z.init = async () => {};
    z.chunk = async (l: number, cz: number, cy: number, cx: number) =>
      Uint16Array.from({ length: 4096 }, (_, k) =>
        value(i, (cz * 16 + (k >> 8)) << l, (cy * 16 + ((k >> 4) & 15)) << l, (cx * 16 + (k & 15)) << l),
      );
    return z;
  });
  await s.init();
  return s;
}
const T = (i: number) => TRUE[i]!;
const imaged = (i: number, z: number, y: number, x: number) => tissue(z + T(i)[0], y + T(i)[1], x + T(i)[2]);

describe('three strips of one tissue', () => {
  it('no value is interpolated or lost to a seam: every voxel on the page is the tissue at its place, across both cuts', async () => {
    const s = await slabOf(imaged);
    const j = joinOf(s, table, assets)!;
    const v = await s.joined(j).counts(0, 30, 34, 0, 2 * STEP + 512, 100, 140);
    let wrong = 0;
    for (let y = 0; y < 2 * STEP + 510; y++) {
      const p = j.voxelAt([31, y, 120]);
      const t = j.trueOf(p.strip, p.voxel);
      if (Math.abs(v[(1 * (2 * STEP + 512) + y) * 40 + 20]! - tissue(...t)) > 0) wrong++;
    }
    expect(wrong).toBe(0);
  });
  it('at a cut both strips show the same voxel of the tissue', async () => {
    const j = joinOf(await slabOf(imaged), table, assets)!;
    for (const [i, s] of j.seams.entries())
      for (const y of [-8, 0, 8].map((d) => Math.round(s.cut) + d)) {
        const [a, b] = [i, i + 1].map((k) => {
          const h = j.shift(k, 0, y);
          return j.trueOf(k, [30 - h[0], y - h[1], 100 - h[2]]);
        }) as unknown as [number[], number[]];
        a.forEach((v, k) => expect(Math.abs(v - b[k]!)).toBeLessThanOrEqual(1));
      }
  });
  it('the middle of a strip stays where it is stated, and nothing moves by more than half a step', async () => {
    const j = joinOf(await slabOf(imaged), table, assets)!;
    for (const i of [0, 1, 2]) {
      expect(j.shift(i, 0, i * STEP + 256).map((v) => v + 0)).toEqual([0, i * STEP, 0]);
      for (let y = 0; y < 512; y += 7) {
        const p = j.pageOf(i, [30, y, 100]);
        const q = j.statedOf(i, [30, y, 100]);
        expect(Math.max(...p.map((v, k) => Math.abs(v - q[k]!)))).toBeLessThanOrEqual(13); // half a step, a little more at a rim
      }
    }
    expect(j.largest).toEqual([8, 2, 8]);
  });
  it('page and strip convert back and forth', async () => {
    const j = joinOf(await slabOf(imaged), table, assets)!;
    let off = 0;
    for (let y = 0; y < 2 * STEP + 500; y++) {
      const v = j.voxelAt([30, y, 100]);
      const p = j.pageOf(v.strip, v.voxel);
      expect(Math.max(...p.map((q, k) => Math.abs(q - [30, y, 100][k]!)))).toBeLessThanOrEqual(1);
      if (p[1] !== y) off++;
    }
    expect(off).toBeLessThan(8); // a row shown twice has one place only
  });
  it('levels agree: a coarser level is moved by the same distance, within half of its voxel', async () => {
    const j = joinOf(await slabOf(imaged), table, assets)!;
    for (const l of [1, 2, 3])
      for (let y = 0; y < (3 * STEP) >> l; y += 3)
        for (const i of [0, 1, 2]) {
          const [a, b] = [j.shift(i, l, y), j.shift(i, 0, (y << l) + (1 << (l - 1)))];
          a.forEach((v, k) => expect(Math.abs(v * 2 ** l - b[k]!)).toBeLessThanOrEqual(2 ** (l - 1) + 1));
        }
  });
  it('the shares of the strips add to 1 in every row', async () => {
    const j = joinOf(await slabOf(imaged), table, assets)!;
    for (let y = 0; y < 3 * STEP; y++) expect([0, 1, 2].reduce((t, i) => t + j.share(i, 0, y), 0)).toBeCloseTo(1, 9);
  });
});

describe('what is on screen', () => {
  it('one brightness at the cut, faded out away from it; no data stays no data', async () => {
    const s = await slabOf((i, z) => (z < 40 ? [1000, 2000, 2000][i]! : 0));
    const r = rows.map((q, k) => [...q.slice(0, 7), k ? 0 : Math.log(2), 0]) as SeamRow[];
    const j = joinOf(s, { v: 1, joins: { 'S/t/1/YO': r } }, assets)!;
    const v = await s.joined(j).counts(0, 20, 21, 0, 900, 100, 101);
    const cut = Math.round(j.seams[0]!.cut);
    for (let y = cut - 60; y < cut + 60; y++) expect(Math.abs(Math.log(v[y + 1]! / v[y]!))).toBeLessThan(0.01);
    expect(v[cut]! / Math.sqrt(2e6)).toBeCloseTo(1, 1);
    expect(v[cut - 210]).toBe(1000);
    expect(v[cut + 210]).toBe(2000);
    expect(Math.max(...(await s.joined(j).counts(0, 60, 62, 0, 900, 100, 101)))).toBe(0);
  });
  it('where the strip on screen holds no data, the other one fills in', async () => {
    const s = await slabOf((i, _z, y) => (i === 1 && y < 40 ? 0 : 500 + i));
    const j = joinOf(s, { v: 1, joins: { 'S/t/1/YO': [[1, 2, 0, 0, 0, 465, 1, 0, 0]] } }, assets)!;
    const v = await s.joined(j).counts(0, 20, 21, STEP, STEP + 60, 100, 101);
    expect(v[20]).toBe(500); // the lower strip has the row, without data
    expect(v[45]).toBe(501);
  });
  it('counts and crop agree, and `valid` marks the data', async () => {
    const s = await slabOf((i, z, y, x) => (z === 21 ? 0 : imaged(i, z, y, x)));
    const j = s.joined(joinOf(s, table, assets)!);
    const b = [18, 26, 440, 500, 100, 110] as const;
    const valid = new Uint8Array(8 * 60 * 10);
    const c = await j.crop(0, ...b, valid);
    (await j.counts(0, ...b)).forEach((v, i) => {
      expect(Math.abs(v - (Math.exp(c[i]!) - 1))).toBeLessThan(1);
      expect(!!valid[i]).toBe(v > 0);
    });
  });
  it('a slab without a row in the table, or with strips far apart, has no join', async () => {
    const s = await slabOf(imaged);
    expect(joinOf(s, { v: 1, joins: {} }, assets)).toBeNull();
    expect(joinOf(s, table, assets.slice(1))).toBeNull();
    const j = new StripJoin(
      [0, 1].map((k) => ({ id: id(k), chunk: k + 1, at: [0, k * STEP, 0], shape: [...SHAPE] })),
      [],
      4,
    );
    expect([j.unknown, j.largest, j.seams[0]!.cut]).toEqual([[[1, 2]], [0, 0, 0], STEP + 26]);
  });
});

describe('names', () => {
  it('~j: with even illumination, at corrected places; older ids keep the stated ones', () => {
    expect(slabVolumeId([id(0), id(1)], 'joined')).toBe(`${id(0)}+${id(1)}~j`);
    expect(parseSlabId(`${id(0)}~j`)).toEqual({ ids: [id(0)], seams: false, even: true, joined: true });
    expect(parseSlabId(`${id(0)}~e`)).toEqual({ ids: [id(0)], seams: false, even: true });
    expect(checkSlabId(`${id(0)}~j`)).toMatchObject({ joined: true });
    const layer = (v: string) => [{ type: 'image', name: 'a', source: `precomputed://https://x.org/virtual/slab/${id(0)}+${id(1)}${v}` }];
    expect(imageSource(layer('~j'))).toEqual({ ids: [id(0), id(1)], virtual: true, seams: false, joined: true });
    expect(imageSource(layer('~e'))).toEqual({ ids: [id(0), id(1)], virtual: true, seams: false });
  });
});

describe('demo/joins.json', () => {
  const t = JSON.parse(fs.readFileSync(new URL('../../../demo/joins.json', import.meta.url), 'utf8')) as JoinTable;
  const list = JSON.parse(fs.readFileSync(new URL('../../../demo/assets.json', import.meta.url), 'utf8')) as JoinAsset[];
  it('names images of the app only, and holds sensible seams', () => {
    const known = new Map<string, Set<number>>();
    for (const a of list) {
      const k = [a.sub, a.session, a.sample, a.stain].join('/');
      known.set(k, (known.get(k) ?? new Set()).add(a.chunk));
    }
    for (const [k, seams] of Object.entries(t.joins)) {
      expect(known.has(k), k).toBe(true);
      expect(/\/15[567]\//.test(k) && k.startsWith('MITU01/')).toBe(false); // held out
      for (const s of seams) {
        expect(s.length).toBe(9);
        expect(known.get(k)!.has(s[0]) && known.get(k)!.has(s[1])).toBe(true);
        expect(Math.max(...s.slice(2, 5).map(Math.abs))).toBeLessThan(260);
        expect(s[5] > 1000 && s[5] < 2048).toBe(true);
        expect(s[6] === 0 ? s.slice(2, 5) : []).toEqual(s[6] === 0 ? [0, 0, 0] : []);
        expect(Math.max(Math.abs(s[7]), Math.abs(s[8]))).toBeLessThanOrEqual(2);
      }
    }
  });
  it('is read once, and again after a failure', async () => {
    const s = await slabOf(imaged);
    let n = 0;
    const real = globalThis.fetch;
    globalThis.fetch = (async () => (n++ ? Response.json(table) : new Response('', { status: 500 }))) as typeof fetch;
    try {
      const j = new Joins('https://x.org/', async () => assets);
      await expect(j.of(s)).rejects.toThrow(/500/);
      expect((await j.of(s))!.seams.length).toBe(2);
      await j.of(s);
      expect(n).toBe(2);
    } finally {
      globalThis.fetch = real;
    }
  });
});
