// The memory of a page (issue #406): how much each store may hold on which device, and what happens when the device has no more.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHUNK_CACHE, freeChunks, LINE, outOfMemory, Slab, Zarr } from '@legacy/zarr.js';
import { isTablet, MEMORY_LIMITS, memoryLimits, VIEW_LIMITS, viewLimits, ViewerMemory, type ChunkQueueLike } from '../src/memory.js';
import { slabProvider, VolumeHost, type PortLike, type WorkerMessage } from '../src/host.js';
import { Wanted } from '../src/wanted.js';

const page = (maxTouchPoints: number, platform: string, coarse: boolean) => ({
  navigator: { maxTouchPoints, platform },
  matchMedia: (q: string) => ({ matches: q === '(pointer: coarse)' && coarse }),
});
const total = (l: object) => Object.values(l).reduce((a, b) => a + b, 0);

describe('the limits', () => {
  it.each([
    ['an iPad, whose Safari says it is a Mac', page(5, 'MacIntel', true), true],
    ['an iPad with a touch pad', page(5, 'MacIntel', false), true],
    ['an iPhone', page(5, 'iPhone', true), true],
    ['an Android tablet', page(5, 'Linux armv81', true), true],
    ['a Mac', page(0, 'MacIntel', false), false],
    ['a laptop with a touch screen', page(10, 'Win32', false), false],
    ['a computer', page(0, 'Linux x86_64', false), false],
  ])('%s', (_, p, tablet) => {
    expect(isTablet(p)).toBe(tablet);
    expect(memoryLimits(p)).toBe(MEMORY_LIMITS[tablet ? 'tablet' : 'computer']);
    expect(viewLimits(p)).toBe(VIEW_LIMITS[tablet ? 'tablet' : 'computer']);
  });
  it('a tablet keeps less in every store, and less than 1.5 GB in all', () => {
    const { tablet, computer } = MEMORY_LIMITS;
    for (const k of Object.keys(tablet) as (keyof typeof tablet)[]) expect(tablet[k], k).toBeLessThan(computer[k]);
    expect(total(tablet)).toBeLessThan(1.5e9);
    expect(tablet.graphics).toBeLessThan(tablet.system); // what is on the card is held in memory too
  });
});

/** a source of Neuroglancer with chunks: [state, priority, number, bytes] */
const source = (...chunks: [number, number, number, number][]) => {
  const s = new Float64Array(8 * 9 + 2);
  for (const [state, tier, n, bytes] of chunks) {
    const i = (state * 3 + tier) * 3;
    [s[i], s[i + 1], s[i + 2]] = [n, bytes, state < 3 ? bytes : 0]; // the size on the card is known once a part is read
  }
  return { s, invalidateCache: vi.fn() };
};
const viewer = (...sources: ReturnType<typeof source>[]) => {
  const limit = (n: number) => ({ sizeLimit: { value: n, defaultValue: n } });
  const queue = {
    capacities: { systemMemory: limit(2e9), gpuMemory: limit(1e9) },
    getStatistics: () => Promise.resolve(new Map(sources.map((q) => [q, q.s]))),
  };
  const limits = () => [queue.capacities.systemMemory, queue.capacities.gpuMemory].map((c) => c.sizeLimit.value / 1e6);
  return { queue: queue as ChunkQueueLike, limits };
};
const [CARD, MEMORY, FAILED] = [0, 1, 6];
const [VISIBLE, RECENT] = [0, 2];

describe('what the viewer holds', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('has the limits as its default too, so that they are in no link', () => {
    const { queue } = viewer();
    new ViewerMemory(queue, { system: 6e8, graphics: 4e8 });
    expect(queue.capacities.systemMemory.sizeLimit).toEqual({ value: 6e8, defaultValue: 6e8 });
    expect(queue.capacities.gpuMemory.sizeLimit).toEqual({ value: 4e8, defaultValue: 4e8 });
  });
  it('tells what is used', async () => {
    const { queue } = viewer(source([CARD, VISIBLE, 1, 3e6], [MEMORY, RECENT, 2, 5e6]), source([CARD, RECENT, 1, 1e6]));
    expect(await new ViewerMemory(queue, { system: 6e8, graphics: 4e8 }).use()).toEqual({
      system: { used: 9e6, limit: 6e8 },
      graphics: { used: 4e6, limit: 4e8 },
    });
  });
  it('gives back what no view shows, keeps half as much, and asks again for what failed', async () => {
    const seen = source([CARD, VISIBLE, 9, 9e6]);
    const old = source([CARD, RECENT, 9, 9e6]);
    const mri = source([CARD, VISIBLE, 1, 1e6], [FAILED, VISIBLE, 1, 0]);
    const { queue, limits } = viewer(seen, old, mri);
    await new ViewerMemory(queue, { system: 6e8, graphics: 4e8 }).giveBack();
    expect(limits()).toEqual([300, 200]);
    expect([seen, old, mri].map((q) => q.invalidateCache.mock.calls.length)).toEqual([0, 1, 1]);
    await vi.advanceTimersByTimeAsync(20_000); // one that failed meanwhile
    expect(mri.invalidateCache).toHaveBeenCalledTimes(2);
  });
  it('never keeps less than the images on screen need', async () => {
    const { queue, limits } = viewer(source([CARD, VISIBLE, 280, 280e6]));
    const m = new ViewerMemory(queue, { system: 6e8, graphics: 4e8 }, VIEW_LIMITS.tablet);
    for (let i = 0; i < 9; i++) await m.giveBack();
    expect(limits()).toEqual([350, 350]);
  });
  it.each([0, 1])('gives a view what it needs, also after %i shortages, and takes it back', async (shortages) => {
    // one strip at the full size of a tablet: 424 MB, of which the card holds what its limit lets it
    const strip = source([CARD, VISIBLE, 98, 392e6], [MEMORY, VISIBLE, 8, 32e6]);
    const { queue, limits } = viewer(strip);
    const m = new ViewerMemory(queue, MEMORY_LIMITS.tablet, VIEW_LIMITS.tablet);
    const [system, graphics] = shortages ? [300, 200] : [600, 400];
    for (let i = 0; i < shortages; i++) await m.giveBack();
    await m.fit();
    expect(limits()).toEqual([Math.max(system!, 550), 550]);
    expect(queue.capacities.gpuMemory.sizeLimit.defaultValue).toBe(550e6); // in no link
    expect(m.tooMuch).toBe(false);
    strip.s.fill(0); // another view, which needs little
    await m.fit();
    expect(limits()).toEqual([system, graphics]);
  });
  it('has an end, and tells when a view needs more than that', async () => {
    const big = source([CARD, VISIBLE, 200, 800e6], [MEMORY, VISIBLE, 50, 200e6]);
    const { queue, limits } = viewer(big);
    const m = new ViewerMemory(queue, MEMORY_LIMITS.tablet, VIEW_LIMITS.tablet);
    await m.fit();
    expect([limits(), m.tooMuch]).toEqual([[1000, 800], true]);
    big.s.fill(0);
    await m.fit();
    expect([limits(), m.tooMuch]).toEqual([[600, 400], false]);
  });
  it('what no view shows does not raise the limits', async () => {
    const { queue, limits } = viewer(source([CARD, RECENT, 100, 390e6], [CARD, VISIBLE, 10, 40e6]));
    await new ViewerMemory(queue, MEMORY_LIMITS.tablet, VIEW_LIMITS.tablet).fit();
    expect(limits()).toEqual([600, 400]);
  });
  it('asks again a few times only', async () => {
    const mri = source([FAILED, VISIBLE, 1, 0]);
    const m = new ViewerMemory(viewer(mri).queue, { system: 6e8, graphics: 4e8 });
    for (let i = 0; i < 50; i++) await m.giveBack();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(mri.invalidateCache).toHaveBeenCalledTimes(8); // 4 times, each now and a little later
  });
});

describe('a read that fails for lack of memory', () => {
  const { max, least, onshort } = CHUNK_CACHE;
  const { retryDelays } = Zarr;
  const N = 32; // bytes of a chunk
  let short: ReturnType<typeof vi.fn>;
  let fails = 0;
  let asked = 0;
  const strip = () => {
    const z = new Zarr('00000000-0000-0000-0000-00000000000a');
    z.levels = [{ path: '0', shape: [1, 4, 64], chunks: [1, 4, 4], sp: [1, 1, 1], tr: [0, 0, 0] }];
    z.top = 0;
    return z;
  };
  beforeEach(() => {
    freeChunks(false);
    Object.assign(CHUNK_CACHE, { max: 8 * N, least: 3 * N, freed: -Infinity, onshort: (short = vi.fn()) });
    Zarr.retryDelays = [0, 0, 0];
    fails = asked = 0;
    vi.stubGlobal('fetch', () => {
      asked++;
      if (fails-- <= 0) return Promise.resolve(new Response(null, { status: 404 })); // all 0, a chunk of N bytes
      const body = { ok: true, status: 200, arrayBuffer: () => Promise.reject(new RangeError('Out of memory')) };
      return Promise.resolve(body as unknown as Response);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    freeChunks(false);
    Object.assign(CHUNK_CACHE, { max, least, onshort, freed: -Infinity });
    Zarr.retryDelays = retryDelays;
  });

  it.each([
    ['Out of memory', true], // Safari
    ['Array buffer allocation failed', true], // Chrome
    ['HTTP 503', false],
  ])('"%s"', (message, yes) => expect(outOfMemory(new RangeError(message))).toBe(yes));

  it('empties the cache, halves its limit, and is read again', async () => {
    const z = strip();
    for (let x = 0; x < 5; x++) await z.chunk(0, 0, 0, x);
    expect([CHUNK_CACHE.bytes, z.bytes]).toEqual([5 * N, 5 * N]);
    [fails, asked] = [2, 0];
    expect(await z.chunk(0, 0, 0, 9)).toEqual(new Uint16Array(16));
    expect(asked).toBe(3);
    expect([...z.cache.keys()]).toEqual(['0/0/0/9']); // all others are gone
    expect([CHUNK_CACHE.bytes, z.bytes, CHUNK_CACHE.max]).toEqual([N, N, 4 * N]); // halved once, though it failed twice
    expect(short).toHaveBeenCalledTimes(1);
  });
  it('is not tried for ever', async () => {
    [fails, asked] = [Infinity, 0];
    await expect(strip().chunk(0, 0, 0, 1)).rejects.toMatchObject({ transient: true, message: expect.stringContaining('Out of memory') });
    expect(asked).toBe(4);
  });
  it('halves the limit once in 5 s, and not below the least', () => {
    const now = vi.spyOn(performance, 'now');
    for (let t = 0; t < 60_000; t += 1000) {
      now.mockReturnValue(1e6 + t);
      freeChunks();
    }
    expect(CHUNK_CACHE.max).toBe(3 * N);
    expect(short).toHaveBeenCalledTimes(12); // each 5 s
  });
  it('is asked again by the viewer, without a message for each', async () => {
    const said: string[] = [];
    const provider = { info: () => Promise.reject(new RangeError('Out of memory')), chunk: () => Promise.reject(new Error('no')) };
    const host = new VolumeHost({ provider: () => provider, claim: () => 1 }, { onError: (m) => said.push(m), short: outOfMemory });
    const ask = async (which: string) => (await host.serve({ which, id: 'a', path: 'info' } as never)).status;
    expect([await ask('slab'), said]).toEqual([503, []]);
    expect([await ask('seg'), said.length]).toEqual([500, 1]); // the result of a model: it is not computed again and again
  });

  describe('while reads wait (#442)', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());
    /** what the page answers to the service worker: `ask(path)` sends one request, `got` has the status of each that was answered */
    function served(pixel: () => number, send: (n: number) => void = () => {}) {
      const s = new Slab(['a', 'b'].map((k) => `00000000-0000-0000-0000-00000000000${k}`));
      s.members.forEach((m: Zarr, i: number) => {
        const level = (sp: number, l: number) => ({ path: String(l), shape: [4, 64 / sp, 64 / sp], chunks: [4, 4, 4], sp: [sp, sp, sp] });
        m.levels = [1, 2].map((sp, l) => ({ ...level(sp, l), tr: [0, 60 * i, 0] }));
        m.top = 1;
        m.init = async () => {};
      });
      const wanted = new Wanted(pixel);
      const p = slabProvider(() => s.init().then(() => s));
      const chunk: typeof p.chunk = (scale, box, info, signal) =>
        wanted.read(scale.resolution[0]! / 1000, (q) => p.chunk(scale, box, info, q), signal);
      const provider = { ...p, chunk };
      const said: string[] = [];
      const isShort = (e: unknown) => outOfMemory(e) && (freeChunks(), true);
      const host = new VolumeHost({ provider: () => provider, claim: () => 3 }, { onError: (m) => said.push(m), short: isShort });
      let handler!: (ev: WorkerMessage) => void;
      host.listen({ addEventListener: (_t, cb) => void (handler = cb), removeEventListener: () => {} });
      const got = new Map<string, number>();
      let sent = 0;
      const ask = (path: string) => {
        const postMessage: PortLike['postMessage'] = (r) => (send(++sent), void got.set(path, (r as { status: number }).status));
        handler({ data: { kind: 'virtual', which: 'slab', ids: 'x', path, rank: 3 }, ports: [{ postMessage }] });
      };
      return { ask, got, said };
    }
    const pieces = (level: number, n: number) =>
      Array.from({ length: n }, (_, i) => [16 * (i % (4 >> level)), 16 * Math.floor(i / (4 >> level))] as const).map(
        ([x, y]) => `${level}/${x}-${x + 16}_${y}-${y + 16}_0-4`,
      );

    it('each one is answered: under way, in the line, put aside, or asked for in between', async () => {
      let px = 1;
      const { ask, got, said } = served(() => px);
      const slow = globalThis.fetch;
      // the archive takes 100 ms for each chunk
      vi.stubGlobal('fetch', (url: string, o: { signal: AbortSignal }) => new Promise((ok, no) => {
        setTimeout(() => ok(slow(url, o)), 100);
        o.signal.addEventListener('abort', () => no(new Error('stopped')));
      })); // prettier-ignore
      const [fine, coarse] = [pieces(0, 16), pieces(1, 4)];
      fine.forEach(ask);
      await vi.advanceTimersByTimeAsync(150);
      expect([LINE.run, LINE.q.length > 100, got.size]).toEqual([8, true, 0]);
      fails = 30; // no more memory
      await vi.advanceTimersByTimeAsync(500);
      expect(short).toHaveBeenCalled();
      px = 1000; // the view goes to a coarser level: what is not there yet is put aside
      coarse.forEach(ask);
      await vi.advanceTimersByTimeAsync(5000);
      expect(coarse.map((p) => got.get(p))).toEqual([200, 200, 200, 200]);
      const aside = fine.filter((p) => !got.has(p));
      expect(aside.length).toBeGreaterThan(8);
      fails = 900; // again, with reads put aside: some are tried four times without success
      freeChunks();
      px = 1;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(fine.filter((p) => !got.has(p))).toEqual([]);
      expect(new Set(fine.map((p) => got.get(p)))).toEqual(new Set([200, 503])); // 503: Neuroglancer asks again
      expect([LINE.run, LINE.q.length, said]).toEqual([0, 0, []]);
    });
    it('one that no view needs any more is answered too, before the service worker gives up', async () => {
      let px = 1;
      const { ask, got } = served(() => px);
      const never = (o: { signal: AbortSignal }) =>
        new Promise((_, no) => o.signal.addEventListener('abort', () => no(new Error('stopped'))));
      vi.stubGlobal('fetch', (_: string, o: { signal: AbortSignal }) => never(o));
      pieces(0, 4).forEach(ask);
      await vi.advanceTimersByTimeAsync(1000);
      px = 1000;
      await vi.advanceTimersByTimeAsync(1000);
      freeChunks();
      await vi.advanceTimersByTimeAsync(250_000);
      expect([...got.values()]).toEqual([503, 503, 503, 503]);
    });
    it('one is answered in time, however often the view goes out and in again', async () => {
      let px = 1;
      const { ask, got, said } = served(() => px);
      let asked = 0;
      vi.stubGlobal('fetch', (_: string, o: { signal: AbortSignal }) => (asked++, new Promise((_ok, no) =>
        o.signal.addEventListener('abort', () => no(new Error('stopped')))))); // prettier-ignore
      pieces(0, 4).forEach(ask);
      for (let t = 0; t < 285; t += 95) {
        px = 1;
        await vi.advanceTimersByTimeAsync(20_000);
        px = 1000; // put aside
        await vi.advanceTimersByTimeAsync(75_000);
      }
      expect(asked).toBeGreaterThan(8); // read on each time
      expect([...got.values()]).toEqual([503, 503, 503, 503]); // before the service worker gives up, after 290 s
      expect([said, LINE.run, LINE.q.length]).toEqual([[], 0, 0]);
    });
    it('an answer that finds no memory itself is sent as "not now"', async () => {
      const { ask, got } = served(
        () => 1,
        (n) => {
          if (n === 1) throw new RangeError('Out of memory');
        },
      );
      pieces(0, 2).forEach(ask);
      await vi.advanceTimersByTimeAsync(20_000);
      expect([...got.values()].sort()).toEqual([200, 503]);
      expect(short).toHaveBeenCalled();
    });
  });
});
