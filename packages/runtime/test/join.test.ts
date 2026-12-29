// Objects over the borders of the tiles (join.ts): the pieces of one object are joined, and two objects that only touch are not joined
// more often than one decoding of the whole box would.
import { describe, expect, it } from 'vitest';
import {
  CoreDecoder,
  decodeInstances,
  describeJob,
  planTiles,
  runJob,
  type Backend,
  type Box,
  type OnnxDecodeInstances,
  type PreparedJob,
} from '../src/index.js';

const DECODE: OnnxDecodeInstances & { sp: number[] } = { kind: 'instances', fg_thr: 0.5, seed_thr: 0.6, min_volume_um3: 0, sp: [1, 1, 1] };
interface Field {
  prob: Float32Array;
  dist: Float32Array;
  dims: [number, number, number];
}
type Disc = [y: number, x: number, r: number];
/** round objects; `dist` falls from 1 in the middle to 0 at the rim, as the network's output does */
function discs(dims: [number, number, number], list: readonly Disc[]): Field {
  const [nz, h, w] = dims;
  const prob = new Float32Array(nz * h * w);
  const dist = new Float32Array(nz * h * w);
  for (let i = 0; i < prob.length; i++) {
    const [y, x] = [Math.floor(i / w) % h, i % w];
    for (const [cy, cx, r] of list) {
      const d = Math.hypot(y - cy, x - cx);
      if (d < r) [prob[i], dist[i]] = [1, Math.max(dist[i]!, 1 - d / r)];
    }
  }
  return { prob, dist, dims };
}
const crop = (a: Float32Array, [nz, , w]: readonly number[], [y0, y1, x0, x1]: Box): Float32Array => {
  const out: number[] = [];
  const h = a.length / nz! / w!;
  for (let z = 0; z < nz!; z++) for (let y = y0; y < y1; y++) out.push(...a.subarray((z * h + y) * w! + x0, (z * h + y) * w! + x1));
  return Float32Array.from(out);
};
/** decoded in cores of `core` voxels and joined; `lab` over the whole field */
function tiled(f: Field, core: number, o = DECODE) {
  const [nz, h, w] = f.dims;
  const j = new CoreDecoder(o);
  for (const t of planTiles([0, h, 0, w], { core, halo: 0 })) {
    const [y0, y1, x0, x1] = t.core;
    j.add({ x0, x1, y0, y1, z0: 0, z1: nz }, [crop(f.prob, f.dims, t.core), crop(f.dist, f.dims, t.core)]);
  }
  const d = j.done();
  const lab = new Uint32Array(nz * h * w);
  for (const b of d.blocks)
    for (let i = 0; i < b.lab.length; i++) {
      const [bw, bh] = [b.x1 - b.x0, b.y1 - b.y0];
      lab[(Math.floor(i / bw / bh) * h + b.y0 + (Math.floor(i / bw) % bh)) * w + b.x0 + (i % bw)] = b.lab[i]!;
    }
  return { ...d, n: d.objs.length, lab };
}
/** the same objects with the same voxels; only their numbers may differ */
function same(t: ReturnType<typeof tiled>, one: ReturnType<typeof whole>): void {
  expect(t.n).toBe(one.n);
  expect(new Set([...t.lab].map((v, i) => `${v} ${one.lab[i]}`)).size).toBe(one.n + +one.lab.includes(0));
  expect(t.lab.every((v, i) => !v === !one.lab[i])).toBe(true);
  const at = (l: typeof one.objs) =>
    l.map((o) => [o.x, o.y, o.z, o.rx, o.ry, o.rz, o.voxels as number].map((v) => +v.toFixed(6)).join()).sort();
  expect(at(t.objs)).toEqual(at(one.objs));
}
const whole = (f: Field, o = DECODE) => decodeInstances(f.prob, f.dist, f.dims, o.sp, o);

describe('objects over tile borders', () => {
  it('discs inside a tile, on a border and on a corner are one object each, as in one decoding', () => {
    const f = discs([3, 48, 48], [[8, 8, 5], [16, 7, 5], [7, 24, 4], [16, 32, 6], [32, 16, 5], [31.5, 31.5, 5], [40, 40, 4]]); // prettier-ignore
    const [t, one] = [tiled(f, 16), whole(f)];
    expect([t.n, one.n]).toEqual([7, 7]);
    same(t, one);
  });
  it('two nuclei that touch along a border stay two, and one with its middle on the border is one', () => {
    const two = discs([1, 32, 32], [[16, 11, 5.5], [16, 20, 5.5]]); // prettier-ignore
    expect(two.prob[16 * 32 + 15]! && two.prob[16 * 32 + 16]!).toBe(1); // they share the border at x = 16
    expect([tiled(two, 16).n, whole(two).n]).toEqual([2, 2]);
    expect(tiled(discs([1, 32, 32], [[16, 15.5, 5.5]]), 16).n).toBe(1);
  });
  it('what lies on the other side of a border without a middle of its own is not an object', () => {
    const f = discs([1, 32, 32], [[10, 20, 5], [21, 20, 6]]); // prettier-ignore
    for (let y = 8; y < 24; y++) for (const x of [14, 15, 16]) f.prob[y * 32 + x] = 1;
    same(tiled(f, 16), whole(f));
    expect(whole(f).n).toBe(2);
  });
  it('the smallest volume is asked of the object, not of its pieces', () => {
    const f = discs([1, 32, 32], [[15.5, 15.5, 4]]); // prettier-ignore
    const size = whole(f).objs[0]!.voxels as number;
    expect(tiled(f, 16, { ...DECODE, min_volume_um3: size }).n).toBe(1);
    expect(tiled(f, 16, { ...DECODE, min_volume_um3: size + 1 })).toMatchObject({ n: 0, objs: [] });
  });
  it('fields made at random give the objects of one decoding, wherever the borders lie', () => {
    let s = 7;
    const rnd = () => (s = (s * 48271) % 2147483647) / 2147483647;
    let total = 0;
    for (let k = 0; k < 40; k++) {
      const f = discs(
        [2, 60, 60],
        Array.from({ length: 28 }, (): Disc => [rnd() * 60, rnd() * 60, 2.5 + rnd() * 5]),
      );
      const one = whole(f);
      total += one.n;
      for (const core of [11, 16, 23, 60]) {
        const t = tiled(f, core);
        expect(t.n).toBe(one.n);
        // where two objects touch, single voxels can go to the other one: the order in which equal voxels are reached differs
        const to = new Map<string, number>();
        t.lab.forEach((v, i) => to.set(`${v} ${one.lab[i]}`, (to.get(`${v} ${one.lab[i]}`) ?? 0) + 1));
        const best = new Map<string, number>();
        for (const [k, c] of to) best.set(k.split(' ')[0]!, Math.max(best.get(k.split(' ')[0]!) ?? 0, c));
        expect([...best.values()].reduce((q, v) => q + v, 0)).toBeGreaterThan(0.99 * t.lab.length);
      }
    }
    expect(total).toBeGreaterThan(500);
  });
  it('a run in tiles gives them, with the objects of the slab only', async () => {
    const f = discs([3, 64, 64], [[32, 32, 6], [32, 10, 5], [10, 32, 5], [50, 50, 5]]); // prettier-ignore
    const backend: Backend = {
      id: 'fake',
      prepare: async (j): Promise<PreparedJob> => ({
        key: j.key,
        core: 32,
        halo: 4,
        align: 'box',
        bounds: [64, 64],
        caps: { id: 'fake', gpu: false, worker: false, blend: 'feather', viewIndependent: true },
        decode: DECODE,
      }),
      runTile: async (_p, _j, t) => ({
        lab: new Uint32Array(0),
        z0: 0,
        z1: 3,
        n: 0,
        float: [crop(f.prob, f.dims, t.read), crop(f.dist, f.dims, t.read)],
        channels: ['p', 'd'],
      }),
    };
    const job = (zA: number, zB: number) =>
      describeJob({ kind: 'onnx', model: 'm', level: 0, box: [0, 64, 0, 64], zA, zB, zA2: 0, zB2: 3, src: { ids: ['x'] } });
    const r = await runJob(job(1, 2), backend);
    expect([r.nUsed, r.blocks.length, r.comps.length]).toEqual([4, 4, 4]);
    expect(new Set(r.blocks.flatMap((b) => [...b.lab])).size).toBe(5);
    expect((await runJob(job(2, 3), backend)).comps).toHaveLength(0); // their middle is on plane 1
  });
});
