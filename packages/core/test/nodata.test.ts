// No data in crops (demo/zarr.js, demo/nd/nd-seg.js): a raw value of 0 is no data (strip padding, a chunk missing from the
// store, outside every strip of a slab). Crops report it in their optional `valid` mask, a stitched slab leaves it out of the
// overlap blend when asked for that mask, failed fetches are retried and then rejected, never read as no data, and fovNorm leaves it out of its window.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINE, Slab, Zarr, lacking } from '@legacy/zarr.js';
import { fovNorm } from '@legacy/nd/nd-seg.js';

/** a zarr id of the right form (zarr.js takes DANDI zarr ids only, issue #69): `u('a')` -> 00000000-0000-0000-0000-00000000000a */
const u = (k: string) => `00000000-0000-0000-0000-${k.padStart(12, '0')}`;
const level = (shape: number[], ty: number) => ({ path: '0', shape, chunks: [1, 4, 4], sp: [1, 1, 1], tr: [0, ty, 0] });

/** a strip of 1 x 8 x 8 voxels whose raw value is `v` except in the zero columns; chunks in `missing` are all 0 */
function strip(id: string, ty: number, v: number, zeroCols: number[], missing: string[] = []): Zarr {
  const z = new Zarr(id);
  z.levels = [level([1, 8, 8], ty)];
  z.top = 0;
  z.init = async () => {};
  z.chunk = async (_l: number, _cz: number, cy: number, cx: number) => {
    const a = new Uint16Array(16);
    if (missing.includes(`${cy}/${cx}`)) return a;
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) a[y * 4 + x] = zeroCols.includes(cx * 4 + x) ? 0 : v;
    return a;
  };
  return z;
}

async function slab(members: Zarr[]): Promise<Slab> {
  const s = new Slab(members.map((m) => m.base.split('/').pop()!));
  s.members = members;
  await s.init();
  return s;
}

describe('crop valid mask', () => {
  it('Zarr.crop: raw 0 and missing chunks are no data, values unchanged', async () => {
    const z = strip(u('a'), 0, 99, [7], ['1/0']);
    const valid = new Uint8Array(64),
      a = await z.crop(0, 0, 1, 0, 8, 0, 8, valid),
      b = await z.crop(0, 0, 1, 0, 8, 0, 8);
    expect([...a]).toEqual([...b]);
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++) {
        const nodata = x === 7 || (y >= 4 && x < 4);
        expect(valid[y * 8 + x]).toBe(nodata ? 0 : 1);
        expect(a[y * 8 + x]).toBeCloseTo(nodata ? 0 : Math.log(100), 5);
      }
  });

  it('Slab.crop: outside the strips and padding are no data; padding does not dilute the overlap', async () => {
    // A covers rows 0-7, B rows 4-11 (overlap 4-7), C rows 12-19 but only columns 0-3; B pads column 6 with 0 and misses its
    // chunk of rows 8-11, columns 4-7 (its own rows 4-7)
    const A = strip(u('a'), 0, 99, []),
      B = strip(u('b'), 4, 399, [6], ['1/1']),
      C = strip(u('c'), 12, 99, []);
    C.levels = [level([1, 8, 4], 12)]; // narrower: columns 4-7 of rows 12-19 are outside every strip
    const s = await slab([A, B, C]);
    const L = s.levels[0]!,
      [, H, W] = L.shape as [number, number, number];
    expect([H, W]).toEqual([20, 8]);
    const n = H * W,
      valid = new Uint8Array(n),
      a = await s.crop(0, 0, 1, 0, H, 0, W, valid),
      plain = await s.crop(0, 0, 1, 0, H, 0, W);
    const at = (y: number, x: number) => y * W + x;
    expect(valid[at(14, 6)]).toBe(0); // outside every strip
    expect(a[at(14, 6)]).toBe(0);
    expect(valid[at(10, 6)]).toBe(0); // B's padding where only B covers
    expect(valid[at(9, 5)]).toBe(0); // B's missing chunk (rows 8-11 of the slab, columns 4-7)
    expect(valid[at(5, 6)]).toBe(1); // overlap: A has data, B pads
    expect(a[at(5, 6)]).toBeCloseTo(Math.log(100), 5); // A's value alone, not darkened by B's zeros
    expect(plain[at(5, 6)]).toBeLessThan(Math.log(100) - 1e-3); // the viewer's blend (unchanged) mixes them
    expect(valid[at(5, 2)]).toBe(1); // overlap, both have data: a blend of the two
    expect(a[at(5, 2)]).toBeCloseTo(plain[at(5, 2)]!, 5);
    expect(a[at(5, 2)]).toBeGreaterThan(Math.log(100));
    expect(a[at(5, 2)]).toBeLessThan(Math.log(400));
  });
});

/** a memcpy-coded blosc chunk of 1 x 4 x 4 uint16 voxels, all `v` */
function blosc(v: number): Uint8Array {
  const raw = new Uint16Array(16).fill(v),
    out = new Uint8Array(16 + 32),
    dv = new DataView(out.buffer);
  out[0] = 2;
  out[1] = 1;
  out[2] = 0x2;
  out[3] = 2;
  dv.setUint32(4, 32, true);
  dv.setUint32(8, 32, true);
  dv.setUint32(12, 48, true);
  out.set(new Uint8Array(raw.buffer), 16);
  return out;
}

describe('Zarr.chunk on fetch errors (issue #211)', () => {
  const delays = Zarr.retryDelays;
  afterEach(() => {
    vi.unstubAllGlobals();
    Zarr.retryDelays = delays;
  });
  const store = () => {
    const z = new Zarr(u('f'));
    z.levels = [level([1, 8, 8], 0)];
    z.top = 0;
    return z;
  };
  it('caches a missing chunk: 404 at once, 403 after it persisted through the retries; neither is read again', async () => {
    Zarr.retryDelays = [0, 0, 0];
    const z = store();
    let calls = 0;
    vi.stubGlobal('fetch', async () => (calls++, new Response(null, { status: 404 })));
    expect([...(await z.chunk(0, 0, 0, 0))].every((v) => v === 0)).toBe(true);
    await z.chunk(0, 0, 0, 0);
    expect(calls).toBe(1);
    calls = 0;
    vi.stubGlobal('fetch', async () => (calls++, new Response(null, { status: 403 })));
    expect([...(await z.chunk(0, 0, 0, 1))].every((v) => v === 0)).toBe(true);
    expect(calls).toBe(3); // asked again before it is accepted as missing
    await z.chunk(0, 0, 0, 1);
    expect(calls).toBe(3); // and not after
  });
  it('a 403 that clears on a retry reads the data', async () => {
    Zarr.retryDelays = [0, 0, 0];
    const z = store();
    let calls = 0;
    vi.stubGlobal('fetch', async () =>
      calls++ === 0 ? new Response(null, { status: 403 }) : new Response(blosc(9) as unknown as BodyInit),
    );
    expect((await z.chunk(0, 0, 0, 0))[0]).toBe(9);
  });
  it('a decoded chunk of the wrong length is retried, then rejected', async () => {
    Zarr.retryDelays = [0, 0];
    const z = store();
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      async () => (
        calls++,
        new Response(
          blosc(3)
            .subarray(0, 16 + 16)
            .map((v, i) => (i === 4 ? 16 : v)) as unknown as BodyInit,
        )
      ),
    );
    await expect(z.chunk(0, 0, 0, 0)).rejects.toThrow(/could not read chunk/);
    expect(calls).toBe(3);
  });
  it('callers of one chunk share one retrying fetch, and all see its result or its failure', async () => {
    Zarr.retryDelays = [0, 0, 0];
    let calls = 0;
    vi.stubGlobal('fetch', async () => (calls++ < 2 ? new Response(null, { status: 503 }) : new Response(blosc(4) as unknown as BodyInit)));
    const z = store();
    const got = await Promise.all([z.chunk(0, 0, 0, 0), z.chunk(0, 0, 0, 0), z.chunk(0, 0, 0, 0)]);
    expect(calls).toBe(3);
    expect(got.every((a) => a[0] === 4)).toBe(true);
    calls = -100;
    vi.stubGlobal('fetch', async () => (calls++, new Response(null, { status: 500 })));
    const z2 = store();
    const bad = await Promise.allSettled([z2.chunk(0, 0, 0, 0), z2.chunk(0, 0, 0, 0)]);
    expect(bad.map((b) => b.status)).toEqual(['rejected', 'rejected']);
    expect(calls).toBe(-100 + 4);
    expect(z2.inflight.size).toBe(0);
    expect(z2.stat.inflight).toBe(0);
  });
  it('an abort ends the backoff and the retries, and the sleep does not hold a read slot', async () => {
    Zarr.retryDelays = [60_000, 60_000, 60_000];
    let calls = 0;
    vi.stubGlobal('fetch', async () => (calls++, new Response(null, { status: 503 })));
    const z = store(),
      ctl = new AbortController();
    const p = z.chunk(0, 0, 0, 0, ctl.signal);
    await new Promise((r) => setTimeout(r, 20));
    expect(LINE.run).toBe(0); // sleeping outside the limiter
    ctl.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(z.inflight.size).toBe(0);
    expect(z.stat.inflight).toBe(0);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toBe(1);
  });
  it('one caller aborting does not stop the fetch another caller waits for', async () => {
    Zarr.retryDelays = [0, 0, 0];
    vi.stubGlobal('fetch', async () => new Response(blosc(6) as unknown as BodyInit));
    const z = store(),
      ctl = new AbortController();
    const a = z.chunk(0, 0, 0, 0, ctl.signal),
      b = z.chunk(0, 0, 0, 0);
    ctl.abort();
    await expect(a).rejects.toMatchObject({ name: 'AbortError' });
    expect((await b)[0]).toBe(6);
  });
  it('retries a transient failure, so the read is the same as without it', async () => {
    Zarr.retryDelays = [0, 0, 0];
    const bytes = blosc(700);
    const run = async (failFirst: number) => {
      const z = store();
      let calls = 0;
      vi.stubGlobal('fetch', async () => {
        if (calls++ < failFirst) return calls % 2 ? new Response(null, { status: 503 }) : Promise.reject(new TypeError('network'));
        return new Response(bytes as unknown as BodyInit);
      });
      const valid = new Uint8Array(16),
        out = await z.crop(0, 0, 1, 0, 4, 0, 4, valid);
      return { out, valid, calls };
    };
    const clean = await run(0),
      flaky = await run(3);
    expect(flaky.calls).toBe(4);
    expect([...flaky.out]).toEqual([...clean.out]);
    expect([...flaky.valid]).toEqual([...clean.valid]);
    expect(flaky.valid.every((v) => v === 1)).toBe(true);
  });
  it('rejects with a clear error when a chunk keeps failing, and reads it fresh next time', async () => {
    Zarr.retryDelays = [0, 0, 0];
    const z = store();
    let calls = 0;
    vi.stubGlobal('fetch', async () => (calls++, new Response(null, { status: 500 })));
    await expect(z.crop(0, 0, 1, 0, 8, 0, 8, new Uint8Array(64))).rejects.toThrow(/could not read 4 chunks.*try again/);
    expect(calls).toBe(16); // 4 chunks x (1 try + 3 retries)
    expect(z.stat.inflight).toBe(0);
    vi.stubGlobal('fetch', async () => new Response(blosc(5) as unknown as BodyInit));
    const valid = new Uint8Array(64),
      out = await z.crop(0, 0, 1, 0, 8, 0, 8, valid);
    expect(valid.every((v) => v === 1)).toBe(true);
    expect(out[0]).toBeCloseTo(Math.log(6), 5);
  });
});

describe('fovNorm', () => {
  const plane = () => {
    const v = new Float32Array(1000);
    for (let i = 0; i < 1000; i++) v[i] = Math.log(1 + 100 + (i % 100));
    return v;
  };
  it('leaves raw-0 voxels out of the window', () => {
    const v = plane();
    v.fill(0, 0, 300); // 30% no data
    const n = fovNorm('nd_cellpose', v)!;
    expect(n.lo).toBeGreaterThan(99);
    const all = fovNorm('nd_cellpose', plane())!;
    expect(n.lo).toBeCloseTo(all.lo, 0);
  });
  it('uses the valid mask when given (seam correction can move no data off 0)', () => {
    const v = plane(),
      valid = new Uint8Array(1000).fill(1);
    for (let i = 0; i < 300; i++) {
      v[i] = -0.2;
      valid[i] = 0;
    }
    const n = fovNorm('nd_cellpose', v, valid)!;
    expect(n.lo).toBeGreaterThan(99);
  });
});

describe('Slab seam correction after a failed read', () => {
  it('a failure leaves no partial correction, and the next setSeams(true) estimates it afresh', async () => {
    const a = strip(u('a'), 0, 400, []),
      b = strip(u('b'), 4, 400, []);
    let fail = true;
    const real = b.chunk;
    b.chunk = async (...args: Parameters<typeof real>) => {
      if (fail) throw new Error('zarr: could not read chunk');
      return real.apply(b, args);
    };
    const s = await slab([a, b]);
    s.levels[s.top]!.offs = [
      [0, 0, 0],
      [0, 4, 0],
    ];
    await expect(s.setSeams(true)).rejects.toThrow();
    expect(s.seam).toBeUndefined();
    fail = false;
    await s.setSeams(true);
    expect(s.seam).toBeInstanceOf(Map);
  });
});

describe('strips the archive does not hold completely', () => {
  /** an archive of strips u('a'), u('b'), ... 100 um apart along y; `broken`: '<letter>/<file>' -> status, or metadata without a scale */
  const archive = (broken: Record<string, number | 'no scale'>) => async (url: string) => {
    const [, id, file] = url.match(/zarr\/0{8}-0{4}-0{4}-0{4}-0{11}([a-f])\/(.*)$/) as unknown as [string, string, string];
    const b = broken[`${id}/${file}`];
    if (typeof b === 'number') return new Response('<Error/>', { status: b });
    if (file !== '.zattrs') return Response.json({ shape: [1, 1, 4, 120, 40], chunks: [1, 1, 4, 64, 40] });
    const coordinateTransformations = [
      { type: 'scale', scale: [1, 1, 1, 1, 1] },
      { type: 'translation', translation: [0, 0, 0, 100 * (id.charCodeAt(0) - 97), 0] },
    ];
    return Response.json({ multiscales: [{ datasets: [{ path: '0', ...(b ? {} : { coordinateTransformations }) }] }] });
  };
  afterEach(() => void vi.unstubAllGlobals());

  it('a metadata read that never answers is given up and read again, so the slab opens with every strip (#268)', async () => {
    const { quietLimit, retryDelays } = Zarr,
      whole = archive({}),
      asked: string[] = [];
    Zarr.quietLimit = 30;
    Zarr.retryDelays = [0, 0, 0];
    try {
      vi.stubGlobal('fetch', (url: string, o?: { signal?: AbortSignal }) => {
        asked.push(url.slice(-10));
        if (asked.length > 1) return whole(url);
        return new Promise((_, no) => o?.signal?.addEventListener('abort', () => no(o.signal!.reason as Error)));
      });
      const s = new Slab(['a', 'b'].map(u));
      await s.init();
      expect(s.ids).toEqual(['a', 'b'].map(u));
      expect(s.lacks).toEqual([]);
      expect(asked.filter((x) => x === asked[0]).length).toBe(2);
    } finally {
      Zarr.quietLimit = quietLimit;
      Zarr.retryDelays = retryDelays;
    }
  });
  describe('reads behind the others (#371)', () => {
    const { quietLimit, retryDelays } = Zarr;
    afterEach(() => void Object.assign(Zarr, { quietLimit, retryDelays }));
    /** answers nothing that is asked with low priority; `low` and `others`: the files asked for */
    const busy = (answer: (url: string) => Promise<Response>) => {
      const low: string[] = [],
        others: string[] = [];
      vi.stubGlobal('fetch', (url: string, o?: RequestInit) => {
        const file = url.split('/').slice(4).join('/');
        if (o?.priority !== 'low') return (others.push(file), answer(url));
        low.push(file);
        return new Promise((_, no) => o.signal?.addEventListener('abort', () => no(o.signal!.reason as Error)));
      });
      return { low, others };
    };
    it('they have no limit of their own, and are asked again once they are wanted, each file once', async () => {
      Zarr.quietLimit = 10;
      Zarr.retryDelays = []; // no second try: a read that was given up must not count as a failed one
      const { low, others } = busy(archive({})),
        now = new AbortController(),
        s = new Slab(['a', 'b'].map(u)),
        done = s.init(false, now.signal);
      await new Promise((r) => setTimeout(r, 40));
      expect([low.length, others.length]).toEqual([2, 0]);
      now.abort();
      await done;
      expect(s.ids).toEqual(['a', 'b'].map(u));
      expect(others.length).toBe(4); // .zattrs and one .zarray of each strip
      expect(new Set(others).size).toBe(4);
      expect(low.length).toBe(2);
    });
    it('when the archive fails after that, the tries are counted as always', async () => {
      Zarr.retryDelays = [0, 0];
      const { others } = busy(async () => new Response(null, { status: 503 })),
        now = new AbortController(),
        done = new Zarr(u('a')).init(false, now.signal);
      now.abort();
      await expect(done).rejects.toThrow(/HTTP 503/);
      expect(others.length).toBe(3);
    });
  });
  it('a slab leaves them out and says which; the others keep their places', async () => {
    vi.stubGlobal('fetch', archive({ 'a/.zattrs': 404, 'c/0/.zarray': 403, 'd/.zattrs': 'no scale' }));
    const s = new Slab(['a', 'b', 'c', 'd', 'e'].map(u));
    await s.init();
    expect(s.ids).toEqual(['b', 'e'].map(u));
    expect(s.lacks).toEqual(['a', 'c', 'd'].map(u));
    expect(s.members.length).toBe(2);
    expect(['a', 'c', 'd'].map((k) => lacking.get(u(k)))).toEqual(['data', 'data', 'place']);
    expect((s.levels[0]!.offs as number[][]).map((o) => o[1])).toEqual([0, 300]);
  });
  it('where a slab lies is known from the finest and the coarsest level: the others are not read', async () => {
    const read: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      const [, id, file] = url.match(/0([ab])\/(.*)$/)!;
      read.push(`${id}/${file}`);
      const l = Number(file![0]);
      if (file !== '.zattrs') return Response.json({ shape: [1, 1, 8 >> l, 120 >> l, 40 >> l], chunks: [1, 1, 8, 64, 40] });
      const at = (f: number) => [
        { type: 'scale', scale: [1, 1, f, f, f] },
        { type: 'translation', translation: [0, 0, 0, id === 'a' ? 0 : 100, 0] },
      ];
      return Response.json({
        multiscales: [{ datasets: [0, 1, 2].map((k) => ({ path: String(k), coordinateTransformations: at(2 ** k) })) }],
      });
    });
    const [part, whole] = [new Slab(['b', 'a'].map(u)), new Slab(['b', 'a'].map(u))];
    await part.init(true);
    expect(read.sort()).toEqual(['a/.zattrs', 'a/0/.zarray', 'a/2/.zarray', 'b/.zattrs', 'b/0/.zarray', 'b/2/.zarray']);
    await whole.init();
    expect(part.ids).toEqual(whole.ids);
    expect(part.top).toBe(2);
    expect(part.levels).toEqual([whole.levels[0], null, whole.levels[2]]);
  });
  it('a passing 403, 500 or 503 is asked again and does not leave the strip out; a lasting 403 is a missing file', async () => {
    const delays = Zarr.retryDelays;
    Zarr.retryDelays = [1, 1, 1];
    for (const status of [403, 500, 503]) {
      const ok = archive({});
      let bad = status === 403 ? 2 : 3;
      vi.stubGlobal('fetch', async (url: string) =>
        url.endsWith('b/.zattrs') && bad-- > 0 ? new Response('<Error/>', { status }) : ok(url),
      );
      const s = new Slab(['a', 'b', 'c'].map(u));
      await s.init();
      expect([s.ids, s.lacks], String(status)).toEqual([['a', 'b', 'c'].map(u), []]);
    }
    vi.stubGlobal('fetch', archive({ 'b/.zattrs': 403 }));
    const s = new Slab(['a', 'b'].map(u));
    await s.init();
    expect(s.lacks).toEqual([u('b')]);
    Zarr.retryDelays = delays;
  });
  it('none left, a single strip, and a failed read are errors with a plain reason', async () => {
    vi.stubGlobal('fetch', archive({ 'a/.zattrs': 404, 'b/.zattrs': 404, 'c/.zattrs': 500 }));
    await expect(new Slab(['a', 'b'].map(u)).init()).rejects.toThrow(/no strip of this slab/);
    await expect(new Zarr(u('a')).init()).rejects.toThrow(/does not hold all files/);
    await expect(new Slab(['a', 'c', 'e'].map(u)).init()).rejects.toThrow(/HTTP 500/);
  });
  describe('Zarr.held: whether the archive holds a whole strip, from listings (#273, #395)', () => {
    const { quietLimit, retryDelays } = Zarr,
      z = strip(u('f'), 0, 1, []);
    z.levels = Array.from({ length: 5 }, (_, l) => ({ ...z.levels[0]!, path: String(l), shape: [128, 256, 256], chunks: [64, 64, 64] }));
    const chunks = (l: { path: string; shape: number[]; chunks: number[] }) => {
      const [nz, ny, nx] = l.shape.map((v, a) => Math.ceil(v / l.chunks[a]!)) as [number, number, number];
      const out: string[] = [`${l.path}/.zarray`];
      for (let a = 0; a < nz; a++) for (let b = 0; b < ny; b++) for (let c = 0; c < nx; c++) out.push(`${l.path}/0/0/${a}/${b}/${c}`);
      return out;
    };
    const whole = z.levels.flatMap((l) => chunks(l as never)),
      part = whole.filter((k) => k !== '3/0/0/1/2/1'), // one chunk of a coarse level is missing
      finest = whole.filter((k) => /zarray|^0\/0\/0\/0\/0\/0$/.test(k)); // one chunk of the finest level is all there is
    type Answer = (signal: AbortSignal, prefix: string) => Promise<Response> | undefined;
    /** the archive holds `keys`; `first`: what it answers to the first listings instead, by their order. Gives the number of listings asked for */
    const at = (keys: string[], ...first: Answer[]) => {
      let asked = 0;
      vi.stubGlobal('fetch', async (url: string, o: { signal: AbortSignal }) => {
        const q = new URL(url).searchParams;
        const other = first[asked++]?.(o.signal, q.get('prefix')!);
        if (other) return other;
        const root = q.get('prefix')!.match(/^zarr\/[^/]+\//)![0];
        const hit = keys
          .map((k) => root + k)
          .sort()
          .filter((k) => k.startsWith(q.get('prefix')!) && k > (q.get('start-after') ?? ''));
        const page = hit.slice(0, Number(q.get('max-keys') ?? 1000));
        const more = page.length < hit.length;
        const rows = page.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('');
        return new Response(
          `<ListBucketResult><KeyCount>${page.length}</KeyCount><IsTruncated>${more}</IsTruncated>${rows}</ListBucketResult>`,
        );
      });
      return () => asked;
    };
    const says = (status: number) => async () => new Response('<Error/>', { status }),
      broken = () => Promise.reject(new TypeError('fetch failed')),
      silent = (signal: AbortSignal) =>
        new Promise<Response>((_, no) => signal.addEventListener('abort', () => no(signal.reason as Error)));
    beforeEach(() => void (Zarr.retryDelays = [0, 0, 0]));
    afterEach(() => void Object.assign(Zarr, { quietLimit, retryDelays }));

    it('tells a whole strip from one with missing parts and one without any image', async () => {
      at(whole);
      expect(await z.held()).toBe('all');
      at(part);
      expect(await z.held()).toBe('part');
      at(finest);
      expect(await z.held()).toBe('part');
      at(whole.filter((k) => k.endsWith('.zarray')));
      expect(await z.held()).toBe('none');
    });
    it('a broken connection is asked for again at once', async () => {
      const asked = at(part, broken, broken, broken);
      expect(await z.held()).toBe('part');
      expect(asked()).toBe(4);
    });
    it('without an answer it fails, so that the page can say so. A busy or slow archive gets one request, not four', async () => {
      const lasting = at(part, broken, broken, broken, broken);
      await expect(z.held()).rejects.toThrow(/could not read the strip's list of files/);
      expect(lasting()).toBe(4);
      const again = at(part, broken);
      await expect(z.held(undefined, [])).rejects.toThrow(); // the caller asks again later
      expect(again()).toBe(1);
      Zarr.quietLimit = 30;
      for (const no of [says(503), says(429), says(500), silent]) {
        const asked = at(part, no);
        await expect(z.held()).rejects.toThrow(/HTTP (503|429|500)|nothing came from/);
        expect(asked()).toBe(1);
      }
    });
    it('an answer that does not tell is not an answer: missing, forbidden, empty, no listing, cut off, or with more pages', async () => {
      const text = (t: string) => async () => new Response(t),
        keys = part.filter((k) => /^[234]\//.test(k)).map((k) => `<Contents><Key>zarr/${u('f')}/${k}</Key></Contents>`),
        listing = (n: number, more = false) =>
          `<ListBucketResult><KeyCount>${n}</KeyCount><IsTruncated>${more}</IsTruncated>${keys.join('')}</ListBucketResult>`;
      for (const [what, first, n] of [
        ['404', [says(404)], 1],
        ['a lasting 403', [says(403), says(403), says(403)], 3],
        ['empty', [text('')], 1],
        ['a web page', [text('<!doctype html><title>Sign in</title>')], 1],
        ['cut in half', [text(listing(keys.length).slice(0, 900))], 1],
        ['more pages', [text(listing(keys.length, true))], 1],
      ] as [string, Answer[], number][]) {
        const asked = at(whole, ...first);
        expect(await z.held(), what).toBeNull();
        expect(asked(), what).toBe(n);
      }
      at(whole, text(listing(keys.length)));
      expect(await z.held()).toBe('part');
      // no chunk of a coarse level, and an answer about a finer one that does not tell
      const bare = whole.filter((k) => k.endsWith('.zarray'));
      for (const odd of [says(404), text(''), text('<!doctype html>')]) {
        at(bare, () => undefined, odd);
        expect(await z.held()).toBeNull();
      }
    });
    it('asks for one listing at a time', async () => {
      let open = 0,
        most = 0;
      const slow: Answer = () => {
        most = Math.max(most, ++open);
        return new Promise((r) => setTimeout(() => (open--, r(new Response('<KeyCount>0</KeyCount>'))), 5));
      };
      at([], slow, slow, slow);
      expect(await z.held()).toBe('none');
      expect(most).toBe(1);
    });
    it('stops when nobody needs it any more, also between two tries', async () => {
      const stop = new AbortController(),
        asked = at(part, silent),
        held = z.held(stop.signal);
      stop.abort();
      await expect(held).rejects.toThrow(/abort/i);
      expect(asked()).toBe(1);
      Zarr.retryDelays = [60_000];
      const later = new AbortController(),
        again = at(part, broken),
        waits = z.held(later.signal);
      setTimeout(() => later.abort(), 20);
      await expect(waits).rejects.toThrow(/abort/i);
      expect(again()).toBe(1);
    });
  });
  it('the read of a strip stops with its signal, and needs no AbortSignal.any, which browsers from before 2024 lack', async () => {
    const own = Object.getOwnPropertyDescriptor(AbortSignal, 'any')!;
    delete (AbortSignal as { any?: unknown }).any;
    try {
      vi.stubGlobal('fetch', archive({}));
      const z = new Zarr(u('a'));
      await z.init();
      expect(z.levels.length).toBe(1);
      const stop = new AbortController();
      let asked = 0;
      vi.stubGlobal('fetch', (_: string, o: { signal: AbortSignal }) => {
        asked++;
        return new Promise((_ok, no) => o.signal.addEventListener('abort', () => no(o.signal.reason as Error)));
      });
      const waits = new Zarr(u('b')).init(false, undefined, stop.signal);
      stop.abort();
      await expect(waits).rejects.toThrow(/abort/i);
      expect(asked).toBe(1);
    } finally {
      Object.defineProperty(AbortSignal, 'any', own);
    }
  });
});
