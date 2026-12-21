// No data in crops (demo/zarr.js, demo/nd/nd-seg.js): a raw value of 0 is no data (strip padding, a chunk missing from the
// store, outside every strip of a slab). Crops report it in their optional `valid` mask, a stitched slab leaves it out of the
// overlap blend when asked for that mask, failed fetches are retried and then rejected, never read as no data, and fovNorm leaves it out of its window.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Slab, Zarr } from '@legacy/zarr.js';
import { fovNorm } from '@legacy/nd/nd-seg.js';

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
  const s = new Slab(members.map((m) => m.base));
  s.members = members;
  await s.init();
  return s;
}

describe('crop valid mask', () => {
  it('Zarr.crop: raw 0 and missing chunks are no data, values unchanged', async () => {
    const z = strip('a', 0, 99, [7], ['1/0']);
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
    const A = strip('a', 0, 99, []),
      B = strip('b', 4, 399, [6], ['1/1']),
      C = strip('c', 12, 99, []);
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
  const raw = new Uint16Array(16).fill(v), out = new Uint8Array(16 + 32), dv = new DataView(out.buffer);
  out[0] = 2; out[1] = 1; out[2] = 0x2; out[3] = 2;
  dv.setUint32(4, 32, true); dv.setUint32(8, 32, true); dv.setUint32(12, 48, true);
  out.set(new Uint8Array(raw.buffer), 16);
  return out;
}

describe('Zarr.chunk on fetch errors (issue #211)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const store = () => {
    const z = new Zarr('x');
    z.levels = [level([1, 8, 8], 0)];
    z.top = 0;
    return z;
  };
  it('caches a missing chunk (404 or 403) as no data and does not retry it', async () => {
    Zarr.retryDelays = [0, 0, 0];
    const z = store();
    let calls = 0;
    vi.stubGlobal('fetch', async () => (calls++, new Response(null, { status: calls === 1 ? 404 : 403 })));
    expect([...(await z.chunk(0, 0, 0, 0))].every((v) => v === 0)).toBe(true);
    await z.chunk(0, 0, 0, 0);
    expect(calls).toBe(1);
    expect([...(await z.chunk(0, 0, 0, 1))].every((v) => v === 0)).toBe(true);
    expect(calls).toBe(2);
  });
  it('retries a transient failure, so the read is the same as without it', async () => {
    Zarr.retryDelays = [0, 0, 0];
    const bytes = blosc(700);
    const run = async (failFirst: number) => {
      const z = store();
      let calls = 0;
      vi.stubGlobal('fetch', async () => {
        if (calls++ < failFirst) return calls % 2 ? new Response(null, { status: 503 }) : Promise.reject(new TypeError('network'));
        return new Response(bytes);
      });
      const valid = new Uint8Array(16), out = await z.crop(0, 0, 1, 0, 4, 0, 4, valid);
      return { out, valid, calls };
    };
    const clean = await run(0), flaky = await run(3);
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
    vi.stubGlobal('fetch', async () => new Response(blosc(5)));
    const valid = new Uint8Array(64), out = await z.crop(0, 0, 1, 0, 8, 0, 8, valid);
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
