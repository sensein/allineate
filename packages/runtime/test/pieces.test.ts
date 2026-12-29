// Unit tests of the runtime's pure pieces: cancellation, priority queue, byte-bounded cache, canonical keys, tiling,
// blending and coverage.
import { describe, expect, it } from 'vitest';
import {
  Blender,
  ByteLru,
  CancelledError,
  PriorityQueue,
  cancel,
  canonicalJson,
  coverage,
  cropToCore,
  featherWeights,
  isCancelled,
  linkedController,
  planTiles,
  raceCancel,
  throwIfCancelled,
  type Box,
} from '../src/index.js';

describe('cancellation', () => {
  it('throwIfCancelled carries the reason', () => {
    const c = new AbortController();
    expect(() => throwIfCancelled(c.signal)).not.toThrow();
    cancel(c, 'the view moved');
    expect(() => throwIfCancelled(c.signal)).toThrow(CancelledError);
    try {
      throwIfCancelled(c.signal);
    } catch (e) {
      expect(isCancelled(e)).toBe(true);
      expect((e as CancelledError).reason).toBe('the view moved');
    }
  });
  it('raceCancel rejects at once on abort while the work goes on', async () => {
    const c = new AbortController();
    let finished = false;
    const slow = new Promise<number>((r) =>
      setTimeout(() => {
        finished = true;
        r(1);
      }, 50),
    );
    const p = raceCancel(slow, c.signal);
    cancel(c, 'stop');
    await expect(p).rejects.toThrow('stop');
    expect(finished).toBe(false);
    await slow;
    expect(finished).toBe(true);
    await expect(raceCancel(Promise.resolve(2), new AbortController().signal)).resolves.toBe(2);
    await expect(raceCancel(Promise.resolve(3), c.signal)).rejects.toBeInstanceOf(CancelledError);
  });
  it('isCancelled recognizes AbortError; linkedController follows any parent', () => {
    expect(isCancelled({ name: 'AbortError' })).toBe(true);
    expect(isCancelled(new Error('x'))).toBe(false);
    const a = new AbortController();
    const b = new AbortController();
    const l = linkedController(a.signal, b.signal, null);
    expect(l.signal.aborted).toBe(false);
    cancel(b, 'b went');
    expect(l.signal.aborted).toBe(true);
    expect((l.signal.reason as CancelledError).reason).toBe('b went');
  });
});

describe('PriorityQueue', () => {
  it('pops smallest first and keeps insertion order for ties', () => {
    const q = new PriorityQueue<string>();
    for (const [s, p] of [
      ['c', 3],
      ['a1', 1],
      ['b', 2],
      ['a2', 1],
      ['z', 0],
      ['a3', 1],
    ] as const)
      q.push(s, p);
    expect(q.toArray()).toEqual(['z', 'a1', 'a2', 'a3', 'b', 'c']);
    expect(q.peek()).toBe('z');
    const out: string[] = [];
    while (q.size) out.push(q.pop()!);
    expect(out).toEqual(['z', 'a1', 'a2', 'a3', 'b', 'c']);
    expect(q.pop()).toBeUndefined();
  });
  it('removes by predicate and stays a heap', () => {
    const q = new PriorityQueue<number>();
    for (let i = 0; i < 100; i++) q.push(i, (i * 37) % 101);
    expect(q.remove((x) => x % 2 === 0)).toHaveLength(50);
    const ps: number[] = [];
    while (q.size) ps.push((q.pop()! * 37) % 101);
    expect(ps).toEqual([...ps].sort((a, b) => a - b));
    expect(() => q.push(1, NaN)).toThrow(RangeError);
  });
});

describe('ByteLru and canonicalJson', () => {
  it('evicts least recently used beyond the byte budget', () => {
    const c = new ByteLru<string>(100);
    c.set('a', 'A', 40);
    c.set('b', 'B', 40);
    expect(c.get('a')).toBe('A'); // a is now the most recent
    c.set('c', 'C', 40); // evicts b
    expect(c.has('b')).toBe(false);
    expect(c.keys()).toEqual(['a', 'c']);
    expect(c.set('huge', 'H', 101)).toBe(false);
    expect(c.stats).toMatchObject({ entries: 2, bytes: 80, hits: 1, evictions: 1 });
    expect(c.get('nope')).toBeUndefined();
    expect(c.stats.misses).toBe(1);
    c.set('k1', 'x', 1);
    expect(c.clear('k')).toBe(1);
    expect(c.clear()).toBe(2);
  });
  it('the same parameters in any key order give the same key', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: null } })).toBe(
      canonicalJson({ a: { c: null, d: [1, { x: 1, y: 2 }] }, b: 1 }),
    );
    expect(canonicalJson({ a: undefined, b: 2 })).toBe('{"b":2}');
    expect(canonicalJson([undefined, 'x'])).toBe('[null,"x"]');
  });
});

describe('planTiles', () => {
  it("with align 'box' the tiles cover the box exactly once, clipped to it, the one nearest the center first", () => {
    const at = (box: Box, core: number) => planTiles(box, { core, halo: 32, bounds: [1500, 4000] }).map((t) => t.core);
    expect(at([0, 150, 0, 50], 100)).toEqual([
      [0, 100, 0, 50],
      [100, 150, 0, 50],
    ]);
    expect(at([0, 1000, 0, 700], 100)[0]).toEqual([400, 500, 300, 400]); // nearest (500, 350); ties keep the order of the rows
    for (const [box, core] of [
      [[13, 977, 250, 1999], 448],
      [[5, 6, 7, 9], 160],
      [[100, 1400, 30, 3080], 384],
    ] as [Box, number][])
      expect(coverage(at(box, core), box)).toMatchObject({ complete: true, overlapped: 0 });
  });
  it('reads a halo around each core, clamped to the level', () => {
    const t = planTiles([0, 200, 100, 300], { core: 100, halo: 32, bounds: [250, 320] });
    const byCore = new Map(t.map((x) => [x.core.join(','), x.read]));
    expect(byCore.get('0,100,100,200')).toEqual([0, 132, 68, 232]);
    expect(byCore.get('100,200,200,300')).toEqual([68, 232, 168, 320]);
    expect(t[0]!.priority).toBeLessThanOrEqual(t[t.length - 1]!.priority);
  });
  it("'lattice' tiles sit on multiples of the core and repeat across pans", () => {
    const boxA: Box = [130, 470, 210, 650];
    const a = planTiles(boxA, { core: 100, align: 'lattice' });
    const b = planTiles([170, 520, 260, 700], { core: 100, align: 'lattice' });
    for (const t of a) t.core.forEach((v, i) => expect(v % 100 === 0 || v === boxA[i]).toBe(true));
    const ka = new Set(a.map((t) => t.read.join(',')));
    expect(b.filter((t) => ka.has(t.read.join(','))).length).toBe(6); // the full tiles inside both views
    expect(a).toHaveLength(5 * 4);
    expect(
      coverage(
        a.map((t) => t.core),
        boxA,
      ).complete,
    ).toBe(true);
  });
  it('a custom centre changes the order, not the tiles', () => {
    const box: Box = [0, 400, 0, 400];
    const a = planTiles(box, { core: 100 });
    const b = planTiles(box, { core: 100, center: [0, 0] });
    expect(b[0]!.core).toEqual([0, 100, 0, 100]);
    expect(new Set(b.map((t) => t.core.join()))).toEqual(new Set(a.map((t) => t.core.join())));
    expect(planTiles([5, 5, 0, 10], { core: 4 })).toEqual([]);
    expect(() => planTiles(box, { core: 0 })).toThrow(RangeError);
  });
});

describe('coverage', () => {
  it('finds holes and overlaps on a grid of blocks', () => {
    const box: Box = [0, 256, 0, 256];
    const tiles = planTiles(box, { core: 100 }).map((t) => t.core);
    expect(coverage(tiles, box, 64)).toMatchObject({ complete: true, blocks: 16, coveredBlocks: 16, uncovered: 0, overlapped: 0 });
    const hole = coverage(tiles.slice(1), box, 64);
    expect(hole.complete).toBe(false);
    expect(hole.uncovered).toBe(100 * 100);
    expect(hole.bad.length).toBeGreaterThan(0);
    const dup = coverage([...tiles, [0, 10, 0, 10]], box, 64);
    expect(dup).toMatchObject({ complete: false, overlapped: 100, coveredBlocks: 15 });
  });
});

describe('cropToCore and Blender', () => {
  it('crops a tile output to its core, plane by plane', () => {
    const read: Box = [10, 14, 20, 25]; // 4 x 5
    const core: Box = [11, 13, 21, 24]; // 2 x 3
    const d = Uint32Array.from({ length: 2 * 4 * 5 }, (_, i) => i);
    const c = cropToCore(d, read, core, 2);
    expect([...c]).toEqual([6, 7, 8, 11, 12, 13, 26, 27, 28, 31, 32, 33]);
    expect(() => cropToCore(d, read, [9, 13, 21, 24], 2)).toThrow(RangeError);
    expect(() => cropToCore(d.subarray(1), read, core, 2)).toThrow(RangeError);
  });

  /** a smooth field over level voxels, as every tile would compute it */
  const field = (y: number, x: number, z: number) => Math.sin(y / 9) + Math.cos(x / 7) + z;
  const tileData = (read: Box, nz: number, bias = 0) => {
    const h = read[1] - read[0];
    const w = read[3] - read[2];
    const a = new Float32Array(nz * h * w);
    for (let z = 0; z < nz; z++)
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) a[(z * h + y) * w + x] = field(read[0] + y, read[2] + x, z) + bias;
    return a;
  };

  it("'crop' reproduces the field exactly from abutting cores", () => {
    const box: Box = [3, 203, 7, 160];
    const tiles = planTiles(box, { core: 64, halo: 16, bounds: [300, 300] });
    const b = new Blender(box, 2, 1, 'crop');
    for (const t of tiles) b.add(t, [tileData(t.read, 2)]);
    const [r] = b.result();
    let md = 0;
    for (let z = 0; z < 2; z++)
      for (let y = box[0]; y < box[1]; y++)
        for (let x = box[2]; x < box[3]; x++) md = Math.max(md, Math.abs(r![(z * 200 + y - 3) * 153 + x - 7]! - field(y, x, z)));
    expect(md).toBeLessThan(1e-5);
    expect(Blender.bytes(box, 2, 1, 'crop')).toBe(4 * 2 * 200 * 153);
  });

  it("'feather' weights sum to one across an overlap and average tile disagreements smoothly", () => {
    const box: Box = [0, 100, 0, 200];
    const tiles = planTiles(box, { core: 100, halo: 10, bounds: [100, 200] });
    expect(tiles).toHaveLength(2);
    const [left, right] = tiles[0]!.core[2] === 0 ? [tiles[0]!, tiles[1]!] : [tiles[1]!, tiles[0]!];
    const wl = featherWeights(left, box, 10).wx;
    const wr = featherWeights(right, box, 10).wx;
    for (let x = 90; x < 110; x++) expect(wl[x - left.read[2]]! + wr[x - right.read[2]]!).toBeCloseTo(1, 5);
    expect(featherWeights(left, box, 10).wy.every((v) => v === 1)).toBe(true); // box edges are not ramped
    // two tiles that disagree by a constant: the blend moves linearly from one to the other across the overlap
    const b = new Blender(box, 1, 1, 'feather', 10);
    b.add(left, [tileData(left.read, 1, 0)]);
    b.add(right, [tileData(right.read, 1, 1)]);
    const [r] = b.result();
    const at = (x: number) => r![50 * 200 + x]! - field(50, x, 0);
    expect(at(80)).toBeCloseTo(0, 5);
    expect(at(120)).toBeCloseTo(1, 5);
    expect(at(95)).toBeGreaterThan(0.2);
    expect(at(95)).toBeLessThan(0.3);
    for (let x = 89; x < 111; x++) expect(at(x + 1)).toBeGreaterThanOrEqual(at(x) - 1e-6);
    expect(() => b.add(left, [])).toThrow(RangeError);
  });
});
