// Even illumination in the page (packages/core/src/illumination.ts, Slab.even in packages/app/site/zarr.js) against Python: the reference
// values of scripts/illumination_parity_golden.py, for one slab per stain at levels 5, 3 and 1 (both faces, a strip's edge, an
// overlap of two strips). Also: when a field does not fit the page's strips, and why a slab has none.
import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Slab, Zarr } from '@legacy/zarr.js';
import { countsFromLog, slabVolumeId, parseSlabId, withSlabValues } from '../src/index.js';
import { EvenField, EvenFields, commonPlane, evenState, imageRecord, type PackedFields, type ShownImage } from '../src/illumination.js';

const read = (p: string) => JSON.parse(fs.readFileSync(new URL(p, import.meta.url), 'utf8')) as unknown;
interface Case {
  file: string;
  boxes: { level: number; name: string; strip: number | null; box: number[]; even: number[] }[];
}
const golden = read('fixtures/illumination.json') as Case[];
const doc = (file: string) => read(`../../../datasets/000108/illumination/${file}`) as PackedFields;

/** the made-up counts of the Python script */
function count(strip: number, z: number, y: number, x: number): number {
  const h = (z * 7919 + y * 104729 + x * 1299709 + strip * 15485863) % 65536;
  return h % 11 === 0 ? 0 : h % 13 === 1 ? 65535 - (h % 7) : h % 7 === 2 ? (h % 120) + 1 : (h % 6000) + 1;
}

/** the page's slab for a field: strips at the field's own places, holding the made-up counts */
async function slabOf(d: PackedFields): Promise<Slab> {
  const L = d.layers[0]!;
  const ids = L.strips.map((s) => s.zarr);
  const s = new Slab(ids);
  s.members = L.strips.map((p, i) => {
    const z = new Zarr(p.zarr);
    z.levels = Array.from({ length: 6 }, (_, l) => {
      const sp = p.voxel_um.map((v) => v * 2 ** l);
      const shape = [2048 >> l, Math.round(L.width_um / sp[1]!), Math.ceil(120000 / sp[2]!)];
      return { path: String(l), shape, chunks: [16, 16, 16], sp, tr: p.origin_um };
    });
    z.top = 5;
    z.init = async () => {};
    z.chunk = async (_l: number, cz: number, cy: number, cx: number) =>
      Uint16Array.from({ length: 4096 }, (_, k) => count(i, cz * 16 + (k >> 8), cy * 16 + ((k >> 4) & 15), cx * 16 + (k & 15)));
    return z;
  });
  await s.init();
  return s;
}
const strips = (s: Slab) => s.members.map((m, i) => ({ id: s.ids[i]!, levels: m.levels }));

afterEach(() => void vi.unstubAllGlobals());

describe('parity with Python', () => {
  for (const c of golden)
    it(c.file, async () => {
      const d = doc(c.file);
      const field = new EvenField(d);
      const slab = await slabOf(d);
      expect(field.mismatch(strips(slab))).toBeNull();
      const even = slab.even(field);
      let off = 0;
      let n = 0;
      for (const b of c.boxes) {
        const [z0, z1, y0, y1, x0, x1] = b.box as [number, number, number, number, number, number];
        let got: ArrayLike<number>;
        if (b.strip === null) got = await even.crop(b.level, z0, z1, y0, y1, x0, x1);
        else {
          const m = slab.members[b.strip]!;
          got = field.correct(slab.ids[b.strip]!, m.levels[b.level]!.sp, b.box, await m.counts(b.level, z0, z1, y0, y1, x0, x1));
        }
        countsFromLog(got).forEach((v, i) => {
          const w = b.even[i]!;
          n++;
          if (v !== w) off++;
          // rounding only: a count of 1, or what 32-bit logarithms can resolve at the top of the range
          expect(Math.abs(v - w), `${b.name}, level ${b.level}, voxel ${i}: ${v}, Python ${w}`).toBeLessThanOrEqual(1);
          expect(v === 0).toBe(w === 0);
        });
      }
      for (const v of [0, 1, 65535]) expect(c.boxes.flatMap((b) => b.even)).toContain(v); // no data, the floor, saturation
      expect(off / n).toBeLessThan(0.01);
    });
});

describe('16-bit counts of a slab without the detour through the logarithm', () => {
  it('stored: the same numbers as from the crop; even: at most 1 count apart, no data alike', async () => {
    const d = doc(golden[0]!.file);
    const slab = await slabOf(d);
    const even = slab.even(new EvenField(d));
    for (const l of [5, 3]) {
      const L = slab.levels[l]!;
      const n = slab.members[0]!.levels[l]!.shape[1]!;
      const y = (L.offs as number[][])[2]![1]!; // where the third strip starts: rows of one strip, of two, of one
      for (const [y0, y1] of [
        [y - 4, y + n - (y - (L.offs as number[][])[1]![1]!) + 4],
        [0, 6],
        [L.shape[1]! - 6, L.shape[1]!],
      ] as const)
        for (const x0 of [0, 300]) {
          const b = [20, 23, y0, y1, x0, x0 + 9] as const;
          expect(await slab.counts(l, ...b)).toEqual(countsFromLog(await slab.crop(l, ...b)));
          const [a, c] = [await even.counts(l, ...b), countsFromLog(await even.crop(l, ...b))];
          expect(a.length).toBe(c.length);
          a.forEach((v, i) => {
            expect(Math.abs(v - c[i]!)).toBeLessThanOrEqual(1);
            expect(v === 0).toBe(c[i] === 0);
          });
        }
    }
  });
});

describe('when a field is applied', () => {
  const d = doc(golden[0]!.file);
  it('the stored slab keeps its values, and the even one shares its strips', async () => {
    const s = await slabOf(d);
    const before = await s.crop(5, 8, 10, 20, 30, 40, 50);
    const e = s.even(new EvenField(d));
    expect(e.members).toBe(s.members);
    expect([...(await e.crop(5, 8, 10, 20, 30, 40, 50))]).not.toEqual([...before]);
    expect([...(await s.crop(5, 8, 10, 20, 30, 40, 50))]).toEqual([...before]);
  });
  it('finds the faces of the slab under a point, inside the volume and one above the other', async () => {
    const f = new EvenField(d);
    const s = await slabOf(d);
    const L = s.levels[0]!;
    const g = f.facesAt(strips(s), (L.shape[1]! / 2) * L.sp[1]!, 50000)!;
    expect(g[0]).toBeGreaterThan(0);
    expect(g[1] - g[0]).toBeGreaterThan(1000);
    expect(g[1]).toBeLessThan(L.shape[0]! * L.sp[0]!);
    expect(f.facesAt(strips(s), 1e9, 0)).toBeNull();
  });
  it('opens on a plane inside the tissue', async () => {
    const s = strips(await slabOf(d));
    const f = new EvenField(d);
    const L = (await slabOf(d)).levels[0]!;
    const all = [];
    for (let i = 1; i < 16; i++)
      for (let j = 1; j < 16; j++) all.push(f.facesAt(s, (L.shape[1]! * L.sp[1]! * i) / 16, (L.shape[2]! * L.sp[2]! * j) / 16));
    const z = commonPlane([f.spans(s[0]!.id)])!.z - Math.min(...s.map((q) => q.levels[0]!.tr[0]!));
    const inside = all.filter((g) => g && z > g[0] && z < g[1]).length;
    expect(inside / all.filter(Boolean).length).toBeGreaterThan(0.8);
    expect(f.spans('other')).toEqual([]);
  });
  it('refuses strips it does not know, other places and other voxel sizes, with the reason', async () => {
    const f = new EvenField(d);
    const s = strips(await slabOf(d));
    const with1 = (o: Partial<{ id: string; sp: number[]; tr: number[] }>) =>
      s.map((q, i) =>
        i !== 1
          ? q
          : { id: o.id ?? q.id, levels: q.levels.map((L) => ({ ...L, ...(o.sp ? { sp: o.sp } : {}), ...(o.tr ? { tr: o.tr } : {}) })) },
      );
    expect(f.mismatch(with1({ id: 'other' }))).toMatch(/leaves out/);
    expect(f.mismatch(with1({ sp: [1, 1, 1] }))).toMatch(/voxel size/);
    expect(f.mismatch(with1({ tr: [0, 0, 0] }))).toMatch(/wrong place/);
    expect(f.mismatch(s.map((q) => ({ ...q, levels: q.levels.map((L) => ({ ...L, tr: L.tr.map((v) => v + 5000) })) })))).toBeNull(); // the slab as a whole
  });
  it('says why a slab has no correction, and asks again after a failed read', async () => {
    const A = [{ zarr: 'a', sub: 'S', session: '1', sample: '2', stain: 'YO' }];
    let up = false;
    vi.stubGlobal('fetch', async () =>
      up ? Response.json({ acquisitions: { 'S/1/2/YO': 'no slab found' } }) : new Response('', { status: 503 }),
    );
    const delays = EvenFields.retryDelays;
    EvenFields.retryDelays = [1, 1];
    const F = new EvenFields('https://h/', async () => A);
    expect(await F.of([{ id: 'zz', levels: [] }])).toMatchObject({
      field: null,
      reason: expect.stringMatching(/not in the list/) as string,
    });
    expect(await F.of([{ id: 'a', levels: [] }])).toMatchObject({ field: null, retry: true });
    up = true;
    expect(await F.of([{ id: 'a', levels: [] }])).toEqual({ field: null, reason: 'no slab found' });
    let n = 0; // one failed read is not even seen
    vi.stubGlobal('fetch', async () =>
      ++n < 2 ? new Response('', { status: 503 }) : Response.json({ acquisitions: { 'S/1/2/YO': 'held out' } }),
    );
    expect(await new EvenFields('https://h/', async () => A).of([{ id: 'a', levels: [] }])).toEqual({ field: null, reason: 'held out' });
    const wait = EvenFields.timeout; // a server that never answers
    EvenFields.timeout = 5;
    vi.stubGlobal(
      'fetch',
      (_u: URL, o: { signal: AbortSignal }) =>
        new Promise((_res, rej) => o.signal.addEventListener('abort', () => rej(o.signal.reason as Error))),
    );
    expect(await new EvenFields('https://h/', async () => A).of([{ id: 'a', levels: [] }])).toMatchObject({ field: null, retry: true });
    EvenFields.timeout = wait;
    EvenFields.retryDelays = delays;
  });
});

describe('the volume id of an even slab', () => {
  it('~j, next to the former ~s; switching keeps the rest of the URL', () => {
    expect(parseSlabId(slabVolumeId(['ab', 'cd'], 'joined'))).toEqual({ ids: ['ab', 'cd'], seams: false, even: true, joined: true });
    const u = `precomputed://https://h/virtual/${'0'.repeat(32)}/slab/ab+cd`;
    expect(withSlabValues(u, 'joined')).toBe(u + '~j');
    expect(withSlabValues(u + '~s', 'joined')).toBe(u + '~j');
    expect(withSlabValues(u + '~j', false)).toBe(u);
    expect(withSlabValues('zarr://https://h/x', 'joined')).toBe('zarr://https://h/x');
  });
});

describe('what is on screen (#273)', () => {
  const s = (stain: string, o: Partial<ShownImage> = {}): ShownImage => ({ stain, even: true, seams: false, ok: true, ...o });
  it('names the state per stain', () => {
    const none = s('LEC', { ok: false });
    expect(evenState([s('YO'), s('NN')])).toEqual({ state: 'even', text: 'even' });
    expect(evenState([s('YO'), none])).toEqual({ state: 'some', text: 'even: YO' });
    expect(evenState([s('YO', { even: false }), none])).toEqual({ state: 'stored', text: 'stored' });
    expect(evenState([none])).toEqual({ state: 'none', text: 'no correction' });
    expect(evenState([s('YO', { ok: false, retry: true })]).state).toBe('wait');
    expect(evenState([s('YO', { ok: false, failed: true })])).toEqual({ state: 'wait', text: 'not loaded' });
    expect(evenState([]).state).toBe('none');
  });
  it('records what a label was drawn on', () => {
    expect(imageRecord([s('YO')])).toBe('even');
    expect(imageRecord([s('YO', { ok: false })])).toBe('stored'); // the switch is on, but this slab has no correction
    expect(imageRecord([s('YO'), s('LEC', { ok: false })])).toBe('mixed');
    expect(imageRecord([s('YO', { even: false, seams: true })])).toBe('seams');
    expect(imageRecord([s('YO', { ok: false, retry: true })])).toBeNull();
    expect(imageRecord([s('YO', { even: false, ok: false, failed: true })])).toBeNull(); // no picture at all
    expect(imageRecord([])).toBeNull();
  });
});

describe('a strip without image data', () => {
  it('is accepted when the file lists it as empty, and keeps its zeros', () => {
    const d = doc('MITU01_20220321h14m52s06_23_NN.json');
    const strips = d.layers[0]!.strips.map((q) => ({ id: q.zarr, levels: [{ sp: q.voxel_um, tr: q.origin_um, shape: [1, 1, 1] }] }));
    const all = [...strips, { ...strips[0]!, id: d.empty![0]!.zarr }];
    const f = new EvenField(d);
    expect(f.mismatch(all)).toBeNull();
    expect([...f.corrected(d.empty![0]!.zarr, [1, 1, 1], [0, 1, 0, 1, 0, 2], new Uint16Array(2))]).toEqual([0, 0]);
    expect(new EvenField({ ...d, empty: [] }).mismatch(all)).toMatch(/leaves out/);
  });
});

describe('the site files', () => {
  it('held-out tissue has no field; every listed file is there and reads', () => {
    const dir = new URL('../../../datasets/000108/illumination/', import.meta.url);
    const { acquisitions } = read('../../../datasets/000108/illumination/index.json') as { acquisitions: Record<string, 1 | string> };
    const files = Object.entries(acquisitions).filter(([, v]) => v === 1);
    for (const [k] of files) {
      expect(k).not.toMatch(/^SChmi53\/|^MITU01\/[^/]+\/15[567]/);
      new EvenField(read(`../../../datasets/000108/illumination/${k.replaceAll('/', '_')}.json`) as PackedFields);
    }
    expect(fs.readdirSync(dir).length).toBe(files.length + 1);
  });
});

describe('one opening plane for the stains of an acquisition', () => {
  const flat = (a: number, b: number, n = 10): [number, number][] => Array.from({ length: n }, () => [a, b]);
  it('lies in the tissue of all of them', () => {
    const p = commonPlane([flat(0, 1000), flat(800, 2000)])!;
    expect([p.z > 800 && p.z < 1000, p.share]).toEqual([true, 1]);
    const bent = commonPlane([[...flat(0, 1000, 8), ...flat(3000, 4000, 2)]])!;
    expect([bent.z > 0 && bent.z < 1000, bent.share]).toEqual([true, 0.8]);
  });
  it('is none when they have no tissue at the same place', () => {
    expect(commonPlane([flat(0, 1000), flat(40000, 41000)])).toBeNull();
    expect(commonPlane([])).toBeNull();
  });
  it('is the same whichever stain is opened (MITU01 128), and each has its own where the stated places are far apart (MITU01 8)', async () => {
    const assets = read('../../../tests/fixtures/strips-000108.json') as {
      zarr: string;
      sub: string;
      session: string;
      sample: string;
      stain: string;
    }[];
    vi.stubGlobal('fetch', async (u: URL) =>
      Response.json(read('../../../datasets/000108/illumination/' + String(u).split('/illumination/')[1])),
    );
    const fields = new EvenFields('http://h/', async () => assets);
    const depth = async (name: string, stains: string[]) => {
      const docs = stains.map((s) => doc(`${name}_${s}.json`));
      const first = docs.map((x) => x.layers[0]!.strips[0]!.zarr);
      return Promise.all(
        docs.map(async (x, i) => {
          const s = x.layers[0]!.strips.map((q) => ({ id: q.zarr, levels: [{ sp: q.voxel_um, tr: q.origin_um, shape: [1, 1, 1] }] }));
          const z0 = Math.min(...s.map((q) => q.levels[0]!.tr[0]!));
          return (
            (await fields.openingDepth(
              s,
              first.filter((_, k) => k !== i),
            ))! + z0
          );
        }),
      );
    };
    const [a, b, c] = await depth('MITU01_20210721h22m29s00_128', ['YO', 'NN', 'LEC']);
    expect(Math.max(a!, b!, c!) - Math.min(a!, b!, c!)).toBeLessThan(1);
    const [nn, yo] = await depth('MITU01_20220326h07m16s28_8', ['NN', 'YO']);
    expect(Math.abs(nn! - yo!)).toBeGreaterThan(10000);
    vi.unstubAllGlobals();
  });
  it('is found also where only the finest and the coarsest level of the strips were read, as for a slab in a view beside another', async () => {
    const assets = read('../../../tests/fixtures/strips-000108.json') as {
      zarr: string;
      sub: string;
      session: string;
      sample: string;
      stain: string;
    }[];
    vi.stubGlobal('fetch', async (u: URL) =>
      Response.json(read('../../../datasets/000108/illumination/' + String(u).split('/illumination/')[1])),
    );
    const { strips } = doc('MITU01_20210721h22m29s00_128_YO.json').layers[0]!;
    const level = (q: (typeof strips)[number], l: number) => ({ sp: q.voxel_um.map((v) => v * 2 ** l), tr: q.origin_um, shape: [1, 1, 1] });
    const depth = (levels: readonly (number | null)[]) =>
      new EvenFields('http://h/', async () => assets).openingDepth(
        strips.map((q) => ({ id: q.zarr, levels: levels.map((l) => (l === null ? null : level(q, l))) })),
      );
    const all = await depth([0, 1, 2]);
    expect(all).toBeGreaterThan(0);
    expect(await depth([0, null, 2])).toBe(all);
    vi.unstubAllGlobals();
  });
});
