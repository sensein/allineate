// The strips of a slab in the two forms of DANDI:000108 (issue #242): OME-Zarr 0.4 in Zarr v2, and 0.6 in Zarr v3 with shards and the corrected
// place in the file. While images are replaced one by one, a slab has both. The same slab from old, new, and mixed strips is the same slab.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BEFORE, filledStrip, FIX, H, JOIN, listOf, SHAPE, SP, STATED, strip, TRUE } from '../../../tests/browser/strip_forms.mjs';
import { describe as says, lacking, madeOn, replaced, Slab, statedPlace, Zarr } from '@legacy/zarr.js';
import { joinOf, slabProvider, type JoinTable } from '../src/index.js';
import { EvenField, type PackedFields } from '../src/illumination.js';

const id = (form: string, i: number) => `0000000${form === 'old' ? 0 : 1}-0000-4000-8000-00000000000${i}`;
const all = (form: 'old' | 'new') => [0, 1, 2].map((i) => [id(form, i), strip(form, i, id('old', i))] as const);
const stores = new Map([...all('old'), ...all('new')]);
const MIXES = {
  old: ['old', 'old', 'old'],
  new: ['new', 'new', 'new'],
  mixed: ['old', 'new', 'old'],
  'mixed the other way': ['new', 'old', 'new'],
};
const table: JoinTable = { v: 2, places: 't', slabs: { 'a/b/1': JOIN } };
const rows = ['old', 'new'].flatMap((f) =>
  [0, 1, 2].map((i) => ({ zarr: id(f, i), sub: 'a', session: 'b', sample: '1', stain: 'NN', chunk: i + 1 })),
);
let asked: { path: string; range: string; cache: string }[] = [];

beforeEach(() => {
  asked = [];
  Zarr.retryDelays = [1, 1, 1];
  vi.stubGlobal('fetch', async (url: string, how: { headers?: { range?: string }; cache?: string } = {}) => {
    const u = new URL(url);
    if (u.pathname === '/') {
      const [, k] = /^zarr\/([^/]+)\//.exec(u.searchParams.get('prefix')!)!;
      return new Response(listOf(k!, stores.get(k!)!, u.searchParams));
    }
    const [, k, path] = /^\/zarr\/([0-9a-f-]{36})\/(.*)$/.exec(u.pathname)!;
    const [range, b] = [how.headers?.range ?? '', stores.get(k!)?.get(path!)];
    asked.push({ path: path!, range, cache: how.cache ?? '' });
    if (!b) return new Response('', { status: 404 });
    if (!range) return new Response(Uint8Array.from(b));
    const [, from, to] = /^bytes=(\d*)-(\d+)$/.exec(range)!;
    return new Response(Uint8Array.from(from ? b.subarray(+from, +to! + 1) : b.subarray(b.length - +to!)), { status: 206 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  Zarr.retryDelays = [250, 750, 2000];
  lacking.clear();
  replaced.clear();
});

async function slabOf(forms: readonly string[], ends: boolean | 'top' = false) {
  const s = new Slab(forms.map(id));
  await s.init(ends);
  return s;
}
const near = (a: readonly number[], b: readonly number[]) => a.forEach((v, k) => expect(v).toBeCloseTo(b[k]!, 6));
const whole = async (s: Slab, l: number) => {
  const [z, y, x] = s.levels[l]!.shape as [number, number, number];
  return s.counts(l, 0, z, 0, y, 0, x);
};

describe('a strip in either form', () => {
  it('has the same voxels at every level, and a whole shard is never asked for', async () => {
    for (const i of [0, 1, 2]) {
      const [a, b] = [new Zarr(id('old', i)), new Zarr(id('new', i))];
      await Promise.all([a.init(), b.init()]);
      expect(b.levels.map((L) => L.shape)).toEqual(a.levels.map((L) => L.shape));
      for (const l of [0, 1, 2]) {
        const [z, y, x] = a.levels[l]!.shape as [number, number, number];
        expect(
          Buffer.from((await b.counts(l, 0, z, 0, y, 0, x)).buffer).equals(Buffer.from((await a.counts(l, 0, z, 0, y, 0, x)).buffer)),
        ).toBe(true);
      }
    }
    const shards = asked.filter((r) => r.path.includes('/c/'));
    expect(shards.length).toBeGreaterThan(0);
    expect(shards.every((r) => r.range)).toBe(true);
  });
  it('asks for a part of a file past the cache of the browser, which would let only one part of it load at a time', async () => {
    for (const k of ['old', 'new'] as const) {
      const z = new Zarr(id(k, 0));
      await z.init();
      await z.counts(0, 0, 16, 0, 192, 0, 96);
    }
    const parts = asked.filter((r) => r.range);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((r) => r.cache === 'no-store')).toBe(true);
    expect(asked.filter((r) => !r.range).every((r) => r.cache === '')).toBe(true); // a whole file is kept
  });
  it('reads the index of a shard once, also when many chunks are asked for at the same time', async () => {
    const z = new Zarr(id('new', 0));
    await z.init();
    await z.counts(0, 0, 16, 0, 192, 0, 96);
    expect(asked.filter((r) => /^bytes=-/.test(r.range))).toHaveLength(1);
    expect(asked.filter((r) => /^bytes=\d/.test(r.range))).toHaveLength(18);
  });
  it('alone lies where its file puts it, as the viewer shows it: a new one at its corrected place', async () => {
    const [a, b] = [new Zarr(id('old', 1)), new Zarr(id('new', 1))];
    await Promise.all([a.init(), b.init()]);
    for (const l of [0, 1, 2]) {
      near(a.levels[l]!.tr, STATED[1]!);
      near(b.levels[l]!.tr, TRUE[1]!);
      near(
        b.levels[l]!.sp,
        [SP[0], H, SP[2]].map((v) => v * 2 ** l),
      );
    }
    near((await statedPlace(id('new', 1)))!, STATED[1]!);
    near((await statedPlace(id('new', 1), true))!, TRUE[1]!);
    near((await statedPlace(id('old', 1), true))!, STATED[1]!);
  });
  it('is known to be whole, or not to be there', async () => {
    for (const f of ['old', 'new']) {
      const z = new Zarr(id(f, 0));
      await z.init();
      expect(await z.held()).toBe('all');
    }
    const gone = new Zarr('00000009-0000-4000-8000-000000000000');
    await expect(gone.init()).rejects.toThrow(/does not hold all files/);
    expect([...lacking.values()]).toEqual(['data']);
  });
  it('is refused in words when it is stored in another way', async () => {
    const store = new Map(stores.get(id('new', 0))!);
    const meta = JSON.parse(new TextDecoder().decode(store.get('0/zarr.json')));
    store.set('0/zarr.json', Uint8Array.from(Buffer.from(JSON.stringify({ ...meta, data_type: 'float32' }))));
    const k = '00000003-0000-4000-8000-000000000000';
    stores.set(k, store);
    await expect(new Zarr(k).init()).rejects.toThrow(/stored in a way that this page cannot read/);
    stores.delete(k);
  });
});

describe('what the metadata of the dandiset say, in the numbers of three images', () => {
  type Row = [name: string, sp: number[], at: number[], fix: [number[], number[]] | null, filled: boolean, stated: [number[], number[]]];
  const images: Row[] = [
    [
      '72 YO 5',
      [2.563, 3.263, 2.563],
      [144212.5, 25249.6, -707.4],
      [
        [1, 0.9001379310344827, 1],
        [115.97143908665748, 2284.5321886896563, -685.4061506779736],
      ],
      true,
      [
        [2.563, 3.625, 2.563],
        [144096.52856091334, 25512.832, -21.99384932202637],
      ],
    ],
    [
      '81 LEC 9',
      [2.564, 3.625, 2.564],
      [162413.5, 53111, 35],
      [
        [1, 1, 1],
        [413.5, -152.875, 35],
      ],
      false,
      [
        [2.564, 3.625, 2.564],
        [162000, 53263.875, 0],
      ],
    ],
    [
      '76 NN 10',
      [2.563, 3.625, 2.563],
      [152000, 16588.541666666668, 0],
      null,
      false,
      [
        [2.563, 3.625, 2.563],
        [152000, 16588.541666666668, 0],
      ],
    ],
  ];
  const steps = (s: number[], t: number[]) => [
    { type: 'scale', scale: [1, 1, ...s] },
    { type: 'translation', translation: [0, 0, ...t] },
  ];
  for (const [name, sp, at, fix, filled, [size, place]] of images)
    it(`${name}: the place in use, and the one stated before`, () => {
      const was = 'db5fd844-dc44-424e-b507-91f98ff2376e';
      const older = 'db5fd844-dc44-424e-b507-91f98ff2376d';
      const output = { name: 'slab' };
      const datasets = [0, 1].map((l) => {
        const transformations = steps(
          sp.map((v) => v * 2 ** l),
          at.map((v, a) => v + (l * sp[a]!) / 2),
        );
        return {
          path: `${l}`,
          coordinateTransformations: [{ type: 'sequence', name: `level-${l}-to-slab`, input: { path: `${l}` }, output, transformations }],
        };
      });
      const correction = fix && [
        { type: 'sequence', name: 'correction', input: { name: 'original' }, output, transformations: steps(...fix) },
      ];
      const allineate = {
        corrected: !!fix,
        ...(fix && { transforms: { correction: filled ? { missing_images: '4.23 mm at 183 places' } : {} } }),
        numbers_before: {
          zarr_id: was,
          earlier_zarr_ids: [older],
          coordinateTransformations: [{ path: '0', coordinateTransformations: steps(size!, place!) }],
        },
      };
      const ome = { version: '0.6', multiscales: [{ datasets, ...(correction && { coordinateTransformations: correction }) }] };
      const d = says({ zarr_format: 3, node_type: 'group', attributes: { ome, allineate } });
      for (const L of d.levels!) near(L.tr, at);
      near(
        d.levels![1]!.sp,
        sp.map((v) => 2 * v),
      );
      expect([d.was, d.filled, !!d.before]).toEqual([[older, was], filled, !!fix]);
      // to the last digit: else the grid of a slab can be a voxel longer than before
      const before = d.before ?? d.levels![0]!;
      expect([before.sp, before.tr]).toEqual([size, place]);
    });
});

describe('a slab of old, new, and mixed strips', () => {
  for (const [name, forms] of Object.entries(MIXES).slice(1))
    it(`${name}: the same place at every level and the same pixels as with old strips, as stated and at corrected places`, async () => {
      const [a, b] = [await slabOf(MIXES.old), await slabOf(forms)];
      const [ja, jb] = [a, b].map((s) => joinOf(s, table, rows)!);
      for (const s of [a, b]) for (const m of s.members) for (const L of m.levels) near(L.tr, STATED[s.members.indexOf(m)]!);
      expect(jb!.other).toEqual([]);
      // the place that is used is the one of the table, once
      for (const i of [0, 1, 2])
        near(
          jb!.trueOf(i, [0, 0, 0])!,
          TRUE[i]!.map((v, k) => v + [SP[0], H, SP[2]][k]! / 2),
        );
      const views = (s: Slab, j: NonNullable<ReturnType<typeof joinOf>>) => [s, s.joined(j), s.joined(j, true)];
      const [va, vb] = [views(a, ja!), views(b, jb!)];
      for (const l of [0, 1, 2]) {
        near(vb[0]!.levels[l]!.origin!, va[0]!.levels[l]!.origin!);
        near(vb[0]!.levels[l]!.sp, va[0]!.levels[l]!.sp);
        for (const k of [0, 1, 2]) {
          expect(vb[k]!.levels[l]!.shape).toEqual(va[k]!.levels[l]!.shape);
          const [p, q] = [await whole(va[k]!, l), await whole(vb[k]!, l)];
          expect(p.some((v) => v > 0)).toBe(true);
          expect(Buffer.from(q.buffer).equals(Buffer.from(p.buffer))).toBe(true);
        }
      }
    });
  it('read at its ends or its coarsest level only, it lies at the same place', async () => {
    for (const ends of [true, 'top'] as const) {
      const [a, b] = [await slabOf(MIXES.old, ends), await slabOf(MIXES.mixed, ends)];
      expect(b.levels.map((L) => L?.shape)).toEqual(a.levels.map((L) => L?.shape));
      near(b.levels[2]!.origin!, a.levels[2]!.origin!);
    }
  });
});

describe('a new file that differs from the one before', () => {
  const k = '00000002-0000-4000-8000-000000000001';
  const with_ = async (change: Parameters<typeof strip>[3], store = strip('new', 1, id('old', 1), change)) => {
    stores.set(k, store);
    const s = new Slab([id('old', 0), k, id('old', 2)]);
    await s.init();
    return { s, j: joinOf(s, table, [...rows, { ...rows[1]!, zarr: k }])! };
  };
  afterEach(() => void stores.delete(k));
  const moved = (d: number[]) => ({ scale: FIX[1]!.scale, shift: FIX[1]!.shift.map((v, a) => v + d[a]!) });

  it('its own place is used, and a place that the table does not have is told', async () => {
    const { j } = await with_({ fix: moved([0, 30, 0]) });
    expect(j.other).toEqual([{ id: k, chunk: 2, um: expect.closeTo(30, 6) as number }]);
    expect(j.trueOf(1, [0, 0, 0])![1]).toBeCloseTo(TRUE[1]![1] + 30 + H / 2, 6);
  });
  it('labels made on the file before are told from then on: which strip moved, and by how much', async () => {
    const { s, j } = await with_({ fix: moved([0, 30, 40]) });
    const [was, now] = [[0, 1, 2].map((i) => id('old', i)).join('+'), s.ids.join('+')];
    s.joined(j);
    expect(madeOn(was, now)).toEqual({ filled: [], moved: [[k, expect.closeTo(50, 6)]] });
    expect(madeOn(now, now)).toEqual({ filled: [], moved: [] });
  });
  it('a strip without a row in the table is told, too: the page showed it as stated', async () => {
    const less = { ...JOIN, stains: { NN: { ...JOIN.stains.NN, strips: JOIN.stains.NN.strips.filter((r) => r[0] !== 2), seams: [] } } };
    const { s } = await with_({ fix: moved([300, 0, 0]) });
    const j = joinOf(s, { ...table, slabs: { 'a/b/1': less } }, [...rows, { ...rows[1]!, zarr: k }])!;
    expect(j.other.map((q) => [q.id, q.chunk])).toEqual([[k, 2]]);
    // 300 um in depth, and what the warp, which it lies by now, changes from its middle to its ends
    expect(j.other[0]!.um).toBeGreaterThan(300);
    expect(j.other[0]!.um).toBeLessThan(320);
  });
  it('a file that says that it is corrected, but not how, is refused', () => {
    const file = (name: string, corrected: boolean) => {
      const d = JSON.parse(Buffer.from(stores.get(id('new', 1))!.get('zarr.json')!).toString()) as Parameters<typeof says>[0] & {
        attributes: { ome: { multiscales: { coordinateTransformations: { name: string }[] }[] }; allineate: { corrected: boolean } };
      };
      d.attributes.ome.multiscales[0]!.coordinateTransformations[0]!.name = name;
      d.attributes.allineate.corrected = corrected;
      return d;
    };
    expect(says(file('correction', true)).before).not.toBeNull();
    expect(() => says(file('fix', true))).toThrow(/corrected, but does not say how/);
  });
  it('with room for missing camera images it starts elsewhere along x, which is no such difference', async () => {
    const { j } = await with_({ fix: moved([0, 0, -100]), filled: true, shape: [SHAPE[0], SHAPE[1], SHAPE[2] + 40] });
    expect(j.other).toEqual([]);
    expect(j.trueOf(1, [0, 0, 0])![2]).toBeCloseTo(TRUE[1]![2] - 100 + SP[2] / 2, 6);
  });

  const field = () => {
    const strips = STATED.map((p, i) => ({ zarr: id('old', i), chunk: i + 1, origin_um: p, voxel_um: SP }));
    const faces = { step_um: 1000, unit_um: 1, shape: [1, 1] as [number, number], top: [0], thickness: [40] };
    const layer = { strips, positions: 'as stored', width_um: 700, background: 100, log_reference: 0, clamp: [0, 1] as [number, number] };
    return new EvenField({
      version: 1,
      layers: [{ ...layer, strip_log: [0, 0.1, 0], rows: [0, 0.2], rows_depth: [0], depth: [0], faces }],
    } as PackedFields);
  };
  const geometry = (s: Slab) => s.members.map((m, i) => ({ id: s.ids[i]!, levels: m.levels, was: m.was, filled: m.filled }));
  it('the light correction of the file before holds for the same voxels under a new id', async () => {
    const [a, b] = [await slabOf(MIXES.old), await slabOf(MIXES.mixed)];
    const f = field();
    expect(f.mismatch(geometry(b))).toMatch(/new file|leaves out/);
    f.follow(geometry(b));
    expect(f.mismatch(geometry(b))).toBeNull();
    expect(Buffer.from((await whole(b.even(f), 0)).buffer).equals(Buffer.from((await whole(a.even(f), 0)).buffer))).toBe(true);
  });
  it('... also when the image was replaced more than once, by any of its ids', async () => {
    const oldest = '00000008-0000-4000-8000-000000000001';
    for (const [was, earlier] of [
      [id('old', 1), [oldest]],
      [oldest, [id('old', 1)]],
    ] as const) {
      // the voxels of the one there is: making them takes seconds on a slow computer
      const store = new Map(stores.get(id('new', 1))!);
      const d = JSON.parse(Buffer.from(store.get('zarr.json')!).toString());
      Object.assign(d.attributes.allineate.numbers_before, { zarr_id: was, earlier_zarr_ids: earlier });
      store.set('zarr.json', Buffer.from(JSON.stringify(d)));
      const { s } = await with_({}, store);
      const f = field();
      f.follow(geometry(s));
      expect(f.mismatch(geometry(s))).toBeNull();
    }
  });
  it('... and does not hold for a file with room for missing images: the page gives the reason', async () => {
    const { s } = await with_({ filled: true });
    const f = field();
    f.follow(geometry(s));
    expect(f.mismatch(geometry(s))).toMatch(/^strip 2 has a new file, with room for camera images that are missing/);
  });
});

describe('a strip with room for missing camera images that sticks out of the slab on both sides (#692)', () => {
  const k = '00000004-0000-4000-8000-000000000001';
  const ids = [id('old', 0), k, id('old', 2)];
  beforeEach(() => void stores.set(k, filledStrip(1, id('old', 1))));
  afterEach(() => void stores.delete(k));
  const opened = async (names: string[]) => {
    const s = new Slab(names);
    await s.init();
    const j = joinOf(s, table, [...rows, { ...rows[1]!, zarr: k }])!;
    s.widen(j);
    return { s, j, own: s.joined(j, true), shown: s.joined(j) };
  };

  it('is shown whole, and the zero point of the slab stays, so everything else is where it was', async () => {
    const [a, b] = [await opened(MIXES.old.map(id)), await opened(ids)];
    for (const l of [0, 1, 2])
      for (const v of ['own', 'shown', 's'] as const) {
        const [pa, pb] = [slabProvider(async () => a[v]), slabProvider(async () => b[v])];
        const [ia, ib] = [await pa.info(), await pb.info()];
        const [sa, sb] = [ia.scales[l]!, ib.scales[l]!];
        expect(b[v].levels[l]!.origin).toEqual(a[v].levels[l]!.origin);
        if (v === 's') continue; // as stated, the strip starts at the place of the file before
        // the same page voxels hold the same values, where all three strips were before
        const end = (s: typeof sa, i: number) => s.voxel_offset[i]! + s.size[i]!;
        const box = [16 / 2 ** l, 296 / 2 ** l, 0, end(sa, 1), 0, end(sa, 2)] as [number, number, number, number, number, number];
        const [p, q] = [await pa.chunk(sa, box, ia, undefined as never), await pb.chunk(sb, box, ib, undefined as never)];
        const [x, y] = [p, q].map((t) => new Uint16Array(t as Uint16Array));
        expect(x!.some((n) => n > 0)).toBe(true);
        if (v === 'own') expect(x!.every((n, i) => n === 0 || Math.abs(n - y![i]!) <= 1)).toBe(true);
      }
  });

  it('... every voxel of it, at every level, in the rows where it is the strip on screen', async () => {
    const { s, j, own } = await opened(ids);
    const m = s.members[1]!;
    const p = slabProvider(async () => own);
    const info = await p.info();
    for (const l of [0, 1, 2]) {
      const f = 2 ** l;
      const S = info.scales[l]!;
      expect(S.voxel_offset[0]).toBeLessThanOrEqual(-Math.floor((BEFORE - 10) / f));
      const y = Math.floor(260 / f);
      expect(j.stripAt(l, y)).toBe(1);
      const d = j.shift(1, l, y);
      const [nz, , nx] = m.levels[l]!.shape as [number, number, number];
      const [x0, z0] = [S.voxel_offset[0]!, S.voxel_offset[2]!];
      const [x1, z1] = [x0 + S.size[0]!, z0 + S.size[2]!];
      expect(d[2]).toBeGreaterThanOrEqual(x0);
      expect(d[2] + nx).toBeLessThanOrEqual(x1);
      expect([d[0] >= z0, d[0] + nz <= z1]).toEqual([true, true]);
      const row = new Uint16Array(
        (await p.chunk(S, [d[2], d[2] + nx, y, y + 1, d[0], d[0] + nz], info, undefined as never)) as Uint16Array,
      );
      expect(row).toEqual(await m.counts(l, 0, nz, y - d[1], y - d[1] + 1, 0, nx));
      // the grid of labels and models holds it, too, and counts from its own start
      const L = own.levels[l]!;
      expect(L.start![2]! * f).toBe(own.levels[0]!.start![2]);
      expect(d[2] - L.start![2]!).toBeGreaterThanOrEqual(0);
      expect(d[2] + nx - L.start![2]!).toBeLessThanOrEqual(L.shape[2]!);
    }
  });

  it('widening it twice changes nothing, and no other slab gets another grid', async () => {
    const { s, j, own } = await opened(ids);
    const was = structuredClone(s.levels);
    s.widen(j);
    expect(s.levels).toEqual(was);
    expect(own.levels).toEqual(was);
    const a = await opened(MIXES.old.map(id));
    expect(a.s.levels.every((L) => L.start!.every((v) => Math.abs(v) === 0))).toBe(true);
    // but what lies before its zero point is shown, and no level shows less than the finest: Neuroglancer uses the ends of that one for all
    const { scales } = await slabProvider(async () => a.own).info();
    const fine = scales[0]!;
    expect(fine.voxel_offset[0]).toBeLessThan(0);
    for (const [l, S] of scales.entries())
      for (const i of [0, 1, 2]) {
        const [from, to] = [S.voxel_offset[i]!, S.voxel_offset[i]! + S.size[i]!];
        expect(from * 2 ** l).toBeLessThanOrEqual(fine.voxel_offset[i]!);
        expect(to * 2 ** l).toBeGreaterThanOrEqual(fine.voxel_offset[i]! + fine.size[i]!);
      }
  });

  it('labels hold for strips stored anew under other ids, and not for one that got room for missing images', async () => {
    const old = MIXES.old.map(id).join('+');
    await opened(MIXES.new.map(id));
    await opened(ids);
    expect(madeOn(old, old)).toEqual({ filled: [], moved: [] });
    expect(madeOn(old, MIXES.new.map(id).join('+'))).toEqual({ filled: [], moved: [] });
    expect(madeOn(old, MIXES.mixed.map(id).join('+'))).toEqual({ filled: [], moved: [] });
    expect(madeOn(old, ids.join('+'))).toEqual({ filled: [k], moved: [] });
    expect(madeOn(ids.join('+'), ids.join('+'))).toEqual({ filled: [], moved: [] });
    expect(madeOn(MIXES.new.map(id).join('+'), old)).toBeNull();
    expect(madeOn(id('old', 0), old)).toBeNull();
    expect(madeOn([id('old', 1), id('old', 0), id('old', 2)].join('+'), MIXES.new.map(id).join('+'))).toBeNull();
  });
});
