// Strips of a slab at corrected places (packages/core/src/join.ts, Slab.joined in packages/app/site/zarr.js), issue #295: one made-up tissue is
// imaged in two stains by three strips each, which lie elsewhere than stated. Joined, both must show that tissue without a break or a
// double, and at the same place.
import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Slab, Zarr } from '@legacy/zarr.js';
import {
  Joins,
  checkJoins,
  checkSlabId,
  copiesIn,
  imageSource,
  joinOf,
  parseSlabId,
  slabVolumeId,
  type JoinAsset,
  type JoinTable,
  type KnotRow,
  type StainRow,
  type StripJoin,
  type Vec3,
} from '../src/index.js';

const id = (k: number) => `00000000-0000-4000-8000-00000000000${k}`;
const SHAPE = [64, 512, 256] as const;
const SP = [2, 4, 2] as const; // um, as stated
const STEP = 460; // stated rows from strip to strip
const ROWS = 2 * STEP + 512;
type Stain = 'NN' | 'YO';
/** voxel height that is right: the archive states 4 for both */
const H = { NN: 4, YO: 3.76 };
/** true place of the middle of each strip against the stated one (um); the same for both stains */
const OFF: Vec3[] = [
  [0, 0, 0],
  [32, -16, -32],
  [52, -8, -56],
];
const place = (st: Stain, i: number): Vec3 => [OFF[i]![0], i * STEP * 4 + 1024 - 256 * H[st] + OFF[i]![1], OFF[i]![2]];
const knots = (): KnotRow[] => OFF.map((o, i) => [i * STEP * 4 + 1024, ...o] as KnotRow);
const row = (st: Stain): StainRow => ({
  h: H[st],
  strips: [0, 1, 2].map((i) => [i + 1, ...place(st, i)] as StainRow['strips'][number]),
  seams: [
    [1, 2, 482, 1, 0, 0],
    [2, 3, 488, 2, 0, 0],
  ],
});
const table = (change: (e: JoinTable['slabs'][string]) => void = () => {}): JoinTable => {
  const e = { knots: knots(), stains: { NN: row('NN'), YO: row('YO') } };
  change(e);
  return { v: 2, places: 't1', slabs: { 'S/t/1': e } };
};
const assetsOf = (st: Stain): JoinAsset[] =>
  [0, 1, 2].map((k) => ({ zarr: id(k), sub: 'S', session: 't', sample: '1', stain: st, chunk: k + 1 }));

/** the tissue at its true place (um): every 0.01 um its own value */
const tissue = (p: Vec3) => {
  const [z, y, x] = p.map((v) => Math.round(v * 100)) as Vec3;
  return 200 + ((((z * 7919 + y * 104729 + x * 1299709) % 50021) + 50021) % 50021);
};
const imaged =
  (st: Stain) =>
  (i: number, z: number, y: number, x: number): number => {
    const p = place(st, i);
    return tissue([p[0] + (z + 0.5) * 2, p[1] + (y + 0.5) * H[st], p[2] + (x + 0.5) * 2]);
  };
let chunksRead: number[] = [];
async function slabOf(value: (strip: number, z: number, y: number, x: number) => number, stated = [0, 1, 2]): Promise<Slab> {
  const s = new Slab([0, 1, 2].map(id));
  s.members = [0, 1, 2].map((i) => {
    const z = new Zarr(id(i));
    z.levels = [{ path: '0', shape: [...SHAPE], chunks: [16, 16, 16], sp: [...SP], tr: [0, stated[i]! * STEP * 4, 0] }];
    z.top = 0;
    z.init = async () => {};
    z.chunk = async (_l: number, cz: number, cy: number, cx: number) => {
      chunksRead.push(i);
      return Uint16Array.from({ length: 4096 }, (_, k) => value(i, cz * 16 + (k >> 8), cy * 16 + ((k >> 4) & 15), cx * 16 + (k & 15)));
    };
    return z;
  });
  await s.init();
  chunksRead = [];
  return s;
}
const joinFor = async (st: Stain, t = table()): Promise<StripJoin> => joinOf(await slabOf(imaged(st)), t, assetsOf(st))!;
const far = (a: readonly number[], b: readonly number[], size: readonly number[]) =>
  Math.max(...a.map((v, k) => Math.abs(v - b[k]!) / size[k]!));

describe.each(['NN', 'YO'] as const)('three strips of one tissue: %s', (st) => {
  it('no value is interpolated: for models and Python, every voxel is the stored one of the strip on screen', async () => {
    const s = await slabOf(imaged(st));
    const j = joinOf(s, table(), assetsOf(st))!;
    const v = await s.joined(j, true).counts(0, 30, 34, 0, ROWS, 100, 140);
    let wrong = 0;
    for (let y = 2; y < ROWS - 20; y++) {
      const p = j.voxelAt([31, y, 120]);
      if (p.voxel[1] < 0 || p.voxel[1] >= 512) continue;
      if (v[(ROWS + y) * 40 + 20] !== tissue(j.trueOf(p.strip, p.voxel)!)) wrong++;
    }
    expect(wrong).toBe(0);
  });
  it('at a cut both strips show the same voxel of the tissue', async () => {
    const j = await joinFor(st);
    for (const [i, s] of j.seams.entries())
      for (const y of [-8, 0, 8].map((d) => Math.round(s.cut) + d)) {
        const [a, b] = [i, i + 1].map((k) => {
          const h = j.shift(k, 0, y);
          return j.trueOf(k, [30 - h[0], y - h[1], 100 - h[2]])!;
        }) as [Vec3, Vec3];
        expect(far(a, b, SP)).toBeLessThanOrEqual(1.001);
      }
  });
  it('page and strip convert back and forth', async () => {
    const j = await joinFor(st);
    let off = 0;
    for (let y = 0; y < ROWS - 20; y++) {
      const v = j.voxelAt([30, y, 100]);
      const p = j.pageOf(v.strip, v.voxel);
      expect(Math.max(...p.map((q, k) => Math.abs(q - [30, y, 100][k]!)))).toBeLessThanOrEqual(1);
      if (p[1] !== y) off++;
    }
    expect(off).toBeLessThan(st === 'NN' ? 14 : 90); // a row shown twice has one place only
  });
  it('levels agree: a coarser level is moved by the same distance, within a voxel of it', async () => {
    const j = await joinFor(st);
    for (const l of [1, 2, 3])
      for (let y = 0; y < ROWS >> l; y += 3)
        for (const i of [0, 1, 2]) {
          const [a, b] = [j.shift(i, l, y), j.shift(i, 0, (y << l) + (1 << (l - 1)))];
          a.forEach((v, k) => expect(Math.abs(v * 2 ** l - b[k]!)).toBeLessThanOrEqual(2 ** (l - 1) * (k === 1 ? 2 : 1) + 1));
        }
  });
  it('the shares of the strips add to 1 in every row', async () => {
    const j = await joinFor(st);
    for (let y = 0; y < ROWS; y++) expect([0, 1, 2].reduce((t, i) => t + j.share(i, 0, y), 0)).toBeCloseTo(1, 9);
  });
});

describe('two stains of one slab', () => {
  it('show the same tissue at the same place, in every row', async () => {
    const [a, b] = [await joinFor('NN'), await joinFor('YO')];
    let most = 0;
    for (let y = 20; y < ROWS - 20; y++) {
      // the slab of YO starts at the same place; both are looked at in the same page row
      const [p, q] = [a, b].map((j) => {
        const v = j.voxelAt([30, y, 100]);
        return j.trueOf(v.strip, v.voxel)!;
      }) as [Vec3, Vec3];
      most = Math.max(most, far(p, q, SP));
    }
    expect(most).toBeLessThanOrEqual(1.001);
  });
  it('sizes: rows of the stain with the wrong voxel height are left out evenly, and the page can say so', async () => {
    expect((await joinFor('NN')).stretch).toBeCloseTo(16 / 1840 / 0.5, 3);
    expect((await joinFor('YO')).stretch).toBeCloseTo((1 + 8 / 920) * (4 / 3.76) - 1, 3);
  });
  it('the middle of a strip stays where it is stated, and nothing moves by more than half a step', async () => {
    const j = await joinFor('NN');
    for (const i of [0, 1, 2]) {
      expect(j.shift(i, 0, i * STEP + 256).map((v) => v + 0)).toEqual([0, i * STEP, 0]);
      expect(j.pageOf(i, [30, 256, 100])).toEqual(j.statedOf(i, [30, 256, 100]));
    }
    expect(j.largest[0]).toBeGreaterThan(14);
    expect(j.largest[0]).toBeLessThanOrEqual(22);
  });
});

describe('strips that can not be joined', () => {
  it('a strip that is a copy of another stain is not shown, and the others stay where they are', async () => {
    const s = await slabOf(imaged('NN'));
    const without = (k: number) =>
      table((e) => {
        const n = e.stains.NN!;
        n.copies = [[k, 'YO']];
        n.strips = n.strips.filter((r) => r[0] !== k);
        n.seams = n.seams.filter((r) => r[0] !== k && r[1] !== k);
      });
    const j = joinOf(s, without(1), assetsOf('NN'))!;
    expect([j.copies, j.left, j.unknown]).toEqual([[[1, 'YO']], [], []]);
    const v = s.joined(j, true);
    expect(v.ids).toEqual([id(1), id(2)]);
    expect(await v.counts(0, 30, 31, 100, 101, 100, 101)).toEqual(new Uint16Array(1)); // only strip 1 has data here
    const p: Vec3 = [30, STEP + 200, 100];
    chunksRead = [];
    await v.preview(0, 16); // the coarse picture reads the strips that are shown, and only those
    expect(new Set(chunksRead)).toEqual(new Set([1, 2]));
    expect(j.voxelAt(p)).toMatchObject({ chunk: 2, voxel: joinOf(s, table(), assetsOf('NN'))!.voxelAt(p).voxel });
    const mid = joinOf(s, without(2), assetsOf('NN'))!;
    const none = table((e) => Object.assign(e.stains.NN!, { copies: [[1, 'YO'], [2, 'YO'], [3, 'YO']], strips: [], seams: [] })); // prettier-ignore
    expect([joinOf(s, none, assetsOf('NN')), copiesIn(s, none, assetsOf('NN')).length]).toEqual([null, 3]);
    expect([mid.unknown, mid.strips.map((q) => q.chunk)]).toEqual([[], [1, 3]]);
  });
  it('a strip can have a voxel height of its own', async () => {
    const k = 4 / 3.8;
    const s = await slabOf(imaged('NN'));
    const j = joinOf(
      s,
      table((e) => (e.stains.NN!.strips[1] = [2, ...place('NN', 1), 3.8])),
      assetsOf('NN'),
    )!;
    const [a, b] = [j.voxelAt([30, 600, 100]), j.voxelAt([30, 800, 100])];
    expect([a.chunk, b.chunk]).toEqual([2, 2]);
    expect(b.voxel[1] - a.voxel[1]).toBeCloseTo(200 * k, -0.5);
    expect(Math.abs(j.pageOf(b.strip, b.voxel)[1] - 800)).toBeLessThan(2);
    expect(j.trueOf(1, [0, 100, 0])![1] - j.trueOf(1, [0, 0, 0])![1]).toBeCloseTo(380, 6);
  });
  it('a seam that could not be measured is named', async () => {
    const j = await joinFor(
      'NN',
      table((e) => (e.stains.NN!.seams[0] = [1, 2, 482, 0, 0, 0])),
    );
    expect(j.unknown).toEqual([[1, 2]]);
  });
  it('a strip that the slab leaves out, as it is stated on top of another one, comes back where it belongs', async () => {
    const s = await slabOf(imaged('NN'), [0, 1, 0.2]); // strip 3 is stated on strip 1
    expect([s.ids, s.dropped]).toEqual([[id(0), id(1)], [id(2)]]);
    expect(s.levels[0]!.shape[1]).toBe(STEP + 512);
    expect(s.listed).toEqual([id(0), id(1), id(2)]); // what a volume id names: without strip 3 it could not come back
    const j = joinOf(s, table(), assetsOf('NN'))!;
    const v = s.joined(j, true);
    expect([v.ids, v.levels[0]!.shape[1]]).toEqual([[id(0), id(1), id(2)], ROWS]); // on the page the strips keep their stated steps
    const p = j.voxelAt([30, 1300, 100]);
    expect(p.chunk).toBe(3);
    expect((await v.counts(0, 30, 31, 1300, 1301, 100, 101))[0]).toBe(tissue(j.trueOf(p.strip, p.voxel)!));
    // one grid for the stated and the corrected places: labels made on one of them load on the other
    expect(s.widen(j).levels[0]!.shape).toEqual(v.levels[0]!.shape);
    expect((await s.counts(0, 30, 31, 1300, 1301, 100, 101))[0]).toBe(0);
    expect(j.far).toEqual([3]); // stated at the place of another strip: named, and not counted as a small move
    expect(j.largest[1]).toBeLessThan(STEP * 4);
    // without a place for it, it stays out
    const none = joinOf(
      s,
      table((e) => e.stains.NN!.strips.pop()),
      assetsOf('NN'),
    )!;
    expect(none.strips.length).toBe(2);
  });
  it('strips that the archive states in the wrong order are put in the right one', async () => {
    const s = await slabOf(imaged('NN'), [2, 1, 0]);
    const j = joinOf(
      s,
      table(),
      [0, 1, 2].map((k) => ({ ...assetsOf('NN')[k]! })),
    )!;
    expect(j.order.map((i) => j.strips[i]!.chunk)).toEqual([1, 2, 3]);
    expect([100, 700, 1300].map((y) => j.voxelAt([0, y, 0]).chunk)).toEqual([1, 2, 3]);
    const v = await s.joined(j, true).counts(0, 30, 31, 100, 101, 100, 101);
    expect(v[0]).toBe(imaged('NN')(0, 30, 100, 100));
  });
  it('a strip without a known place shows only where no other strip has data', async () => {
    const s = await slabOf((i, z) => (i === 1 && z < 32 ? 0 : 1000 + i));
    const j = joinOf(
      s,
      table((e) => e.stains.NN!.strips.pop()),
      assetsOf('NN'),
    )!;
    expect([j.left, j.order.length]).toEqual([[3], 2]);
    const v = await s.joined(j, true).counts(0, 10, 51, 940, 941, 100, 101);
    expect([v[0], v[40]]).toEqual([1002, 1001]);
  });
});

describe('what is on screen', () => {
  const light = Math.log(2);
  const lit = table((e) => (e.stains.NN!.seams[0] = [1, 2, 482, 1, light, 0]));
  it('one brightness at the cut, faded out away from it; no data stays no data', async () => {
    const s = await slabOf((i, z) => (z < 40 ? [1000, 2000, 2000][i]! : 0));
    const j = joinOf(s, lit, assetsOf('NN'))!;
    const v = await s.joined(j).counts(0, 20, 21, 0, 900, 100, 101);
    const cut = Math.round(j.seams[0]!.cut);
    for (let y = cut - 60; y < cut + 60; y++) expect(Math.abs(Math.log(v[y + 1]! / v[y]!))).toBeLessThan(0.01);
    expect(v[cut]! / Math.sqrt(2e6)).toBeCloseTo(1, 1);
    expect(v[cut - 210]).toBe(1000);
    expect(v[cut + 210]).toBe(2000);
    expect(Math.max(...(await s.joined(j).counts(0, 58, 60, 0, 900, 100, 101)))).toBe(0);
  });
  it('models and Python: no change of brightness and no mixing, also at a cut', async () => {
    const s = await slabOf((i) => [1000, 2000, 2000][i]!);
    const j = joinOf(s, lit, assetsOf('NN'))!;
    const v = await s.joined(j, true).counts(0, 20, 21, 0, 900, 100, 101);
    const cut = Math.round(j.seams[0]!.cut);
    expect(new Set(v)).toEqual(new Set([1000, 2000]));
    expect([v[cut - 1], v[cut]]).toEqual([1000, 2000]);
    const c = await s.joined(j, true).crop(0, 20, 21, cut - 1, cut + 1, 100, 101);
    expect([...c].map((q) => Math.round(Math.exp(q) - 1))).toEqual([1000, 2000]);
  });
  it('where the strip on screen holds no data, the other one fills in, and only that part of it is read', async () => {
    const s = await slabOf((i, _z, y, x) => (i === 1 && y < 40 && x < 100 ? 0 : 500 + i));
    const j = joinOf(
      s,
      table((e) => e.stains.NN!.seams.splice(0, 1, [1, 2, 465, 1, 0, 0])),
      assetsOf('NN'),
    )!;
    const v = await s.joined(j).counts(0, 20, 21, STEP + 16, STEP + 48, 60, 220);
    expect(v[4 * 160 + 5]).toBe(500);
    expect(v[4 * 160 + 100]).toBe(501);
    expect(v[31 * 160 + 5]).toBe(501);
    expect(chunksRead.filter((i) => i === 0).length).toBeLessThanOrEqual(12); // of 33 in the whole width
  });
  it('away from the blend only the strip on screen is read', async () => {
    const s = await slabOf(imaged('NN'));
    const j = joinOf(s, table(), assetsOf('NN'))!;
    const cut = Math.round(j.seams[0]!.cut);
    await s.joined(j).counts(0, 24, 40, cut + 8, cut + 24, 32, 200);
    expect(new Set(chunksRead)).toEqual(new Set([1]));
  });
  it('counts and crop agree, and `valid` marks the data', async () => {
    const s = await slabOf((i, z, y, x) => (z === 21 ? 0 : imaged('NN')(i, z, y, x)));
    const j = s.joined(joinOf(s, table(), assetsOf('NN'))!);
    const b = [18, 26, 440, 500, 100, 110] as const;
    const valid = new Uint8Array(8 * 60 * 10);
    const c = await j.crop(0, ...b, valid);
    (await j.counts(0, ...b)).forEach((v, i) => {
      expect(Math.abs(v - (Math.exp(c[i]!) - 1))).toBeLessThan(1);
      expect(!!valid[i]).toBe(v > 0);
    });
  });
});

describe('the table', () => {
  const NAN = Number.NaN;
  it('a slab without an entry, or that this site does not list, has no join', async () => {
    const s = await slabOf(imaged('NN'));
    expect(joinOf(s, { v: 2, places: 't1', slabs: {} }, assetsOf('NN'))).toBeNull();
    expect(
      joinOf(
        s,
        table((e) => delete e.stains.NN),
        assetsOf('NN'),
      ),
    ).toBeNull();
    expect(joinOf(s, table(), assetsOf('NN').slice(1))).toBeNull();
  });
  it.each([
    ['no numbers', (e: JoinTable['slabs'][string]) => (e.knots[1]![2] = NAN)],
    ['null', (e) => (e.stains.NN!.strips[1]![2] = null as unknown as number)],
    ['a short row', (e) => (e.stains.NN!.seams[0] = [1, 2, 480] as unknown as StainRow['seams'][number])],
    ['no knots', (e) => (e.knots = [])],
    ['knots out of order', (e) => e.knots.reverse()],
    ['a voxel height of 0', (e) => (e.stains.NN!.h = 0)],
    ['a strip twice', (e) => (e.stains.NN!.strips[1]![0] = 1)],
    ['a brightness of e^9', (e) => (e.stains.NN!.seams[0]![4] = 9)],
  ] as [string, (e: JoinTable['slabs'][string]) => unknown][])('an entry with %s is refused', async (_n, change) => {
    const s = await slabOf(imaged('NN'));
    expect(() =>
      joinOf(
        s,
        table((e) => void change(e)),
        assetsOf('NN'),
      ),
    ).toThrow(/^joins\.json: S\/t\/1 NN: /);
  });
  it('another version, or no table at all, is refused', () => {
    for (const t of [null, 7, [], {}, { v: 1, joins: {} }, { v: 2 }, { v: 2, slabs: {} }])
      expect(() => checkJoins(t)).toThrow(/^joins\.json: /);
  });
  describe('reading it', () => {
    afterEach(() => vi.unstubAllGlobals());
    const answers = (...a: (() => Response)[]) => {
      let n = 0;
      vi.stubGlobal('fetch', async () => a[Math.min(n++, a.length - 1)]!());
      return () => n;
    };
    const missing = () => new Response('', { status: 404 });
    it('a failed read is tried once more', async () => {
      const n = answers(missing, () => Response.json(table()));
      const j = new Joins('https://x.org/', async () => assetsOf('NN'));
      const s = await slabOf(imaged('NN'));
      expect((await j.of(s))!.seams.length).toBe(2);
      await j.of(s);
      expect(n()).toBe(2);
    });
    it('then it stays failed, so that places do not change while the page is open', async () => {
      const n = answers(missing, missing, () => Response.json(table()));
      const j = new Joins('https://x.org/', async () => assetsOf('NN'));
      const s = await slabOf(imaged('NN'));
      await expect(j.of(s)).rejects.toThrow(/404/);
      await expect(j.of(s)).rejects.toThrow(/404/);
      expect(n()).toBe(2);
    });
  });
});

describe('names', () => {
  it('~j: with even illumination, at corrected places', () => {
    expect(slabVolumeId([id(0), id(1)], 'joined')).toBe(`${id(0)}+${id(1)}~j`);
    expect(parseSlabId(`${id(0)}~j`)).toEqual({ ids: [id(0)], seams: false, even: true, joined: true });
    expect(parseSlabId(`${id(0)}~e`)).toBeNull();
    expect(checkSlabId(`${id(0)}~j`)).toMatchObject({ joined: true });
    expect(slabVolumeId([id(0), id(1)], 'places')).toBe(`${id(0)}+${id(1)}~p`); // stored counts, at corrected places
    expect(parseSlabId(`${id(0)}~p`)).toEqual({ ids: [id(0)], seams: false, even: false, joined: true });
    const layer = (v: string) => [{ type: 'image', name: 'a', source: `precomputed://https://x.org/virtual/slab/${id(0)}+${id(1)}${v}` }];
    expect(imageSource(layer('~j'))).toEqual({ ids: [id(0), id(1)], virtual: true, seams: false, joined: true });
    expect(imageSource(layer('~p'))).toMatchObject({ joined: true });
    expect(imageSource(layer(''))).toEqual({ ids: [id(0), id(1)], virtual: true, seams: false });
  });
});

describe('datasets/collections/index.json', () => {
  it('the views of the front page name slabs that the page can open', () => {
    const text = fs.readFileSync(new URL('../../../datasets/collections/index.json', import.meta.url), 'utf8');
    const ids = [...text.matchAll(/virtual\/slab\/([^"/|]+)/g)].map((m) => m[1]!);
    expect(ids.length).toBeGreaterThan(0);
    for (const v of ids) expect(checkSlabId(v), v.slice(-4)).not.toBeNull();
  });
});

describe('packages/app/site/joins.json', () => {
  const read = (f: string): unknown => JSON.parse(fs.readFileSync(new URL('../../../packages/app/site/' + f, import.meta.url), 'utf8'));
  const t = checkJoins(read('joins.json'));
  const list = read('../../../tests/fixtures/strips-000108.json') as JoinAsset[];
  it('names images of the app only, and every entry can be used', () => {
    const known = new Map<string, JoinAsset[]>();
    for (const a of list) {
      const k = [a.sub, a.session, a.sample, a.stain].join('/');
      known.set(k, [...(known.get(k) ?? []), a]);
    }
    let n = 0;
    for (const [k, e] of Object.entries(t.slabs)) {
      expect(/^MITU01\/[^/]*\/15[567]$/.test(k)).toBe(false); // held out
      for (const [st, s] of Object.entries(e.stains)) {
        const rows = known.get(`${k}/${st}`)!;
        expect(rows, `${k} ${st}`).toBeTruthy();
        if (!s.strips.length) continue; // copies of another stain only
        expect(s.strips.every((r) => rows.some((a) => a.chunk === r[0]))).toBe(true);
        for (const r of s.seams) expect(r[2] > 900 && r[2] <= 2048, `${k} ${st} ${r[0]}`).toBe(true);
        // the places on the page: as many strips as the table has, one after the other
        const members = rows.map((a) => {
          const r = s.strips.find((q) => q[0] === a.chunk);
          return { levels: [{ tr: r ? [r[1], r[2], r[3]] : [0, 0, 0], sp: [2.56, 3.625, 2.56], shape: [2048, 2048, 30000] }] };
        });
        const j = joinOf({ ids: rows.map((a) => a.zarr), members }, t, list)!;
        expect(
          j.seams.every((q, i) => Number.isFinite(q.cut) && (!i || q.cut > j.seams[i - 1]!.cut)),
          `${k} ${st}`,
        ).toBe(true);
        n++;
      }
    }
    expect(n).toBeGreaterThan(300);
  });
});

describe('Python (allineate.places) and this module', () => {
  // tests/test_strip_places.py checks the same numbers
  const { slabs } = JSON.parse(fs.readFileSync(new URL('fixtures/strip-places.json', import.meta.url), 'utf8')) as {
    slabs: {
      slab: string;
      stain: string;
      entry: JoinTable['slabs'][string];
      strips: Record<string, [Vec3, Vec3, Vec3]>;
      points: { page: Vec3; chunk: number; voxel: Vec3; back: Vec3; stated: Vec3; um: Vec3 }[];
    }[];
  };
  it.each(slabs)('$slab $stain', ({ slab, stain, entry, strips, points }) => {
    const [sub, session, sample] = slab.split('/') as [string, string, string];
    const rows = Object.entries(strips);
    const j = joinOf(
      { ids: rows.map(([c]) => c), members: rows.map(([, [tr, sp, shape]]) => ({ levels: [{ tr, sp, shape }] })) },
      { v: 2, places: 't', slabs: { [slab]: entry } },
      rows.map(([c]) => ({ zarr: c, sub, session, sample, stain, chunk: +c })),
    )!;
    for (const p of points) {
      const v = j.voxelAt(p.page);
      expect([v.chunk, v.voxel]).toEqual([p.chunk, p.voxel]);
      expect(j.pageOf(v.strip, v.voxel)).toEqual(p.back);
      j.statedOf(v.strip, v.voxel).forEach((q, k) => expect(q).toBeCloseTo(p.stated[k]!, 3));
      j.trueOf(v.strip, v.voxel)!.forEach((q, k) => expect(q).toBeCloseTo(p.um[k]!, 3));
    }
  });
});
