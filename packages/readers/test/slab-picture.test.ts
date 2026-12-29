// The small pictures of slabs (issue #407): what is read for one, that nothing of it is kept, and what the page does when no worker
// starts or one ends. The canvases and the packing are in tests/browser/thumbnails_test.mjs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHUNK_CACHE, outOfMemory, Zarr } from '@legacy/zarr.js';
import { Reader, SlabPictures, type WorkerLike } from '../src/index.js';
import { gray, slabPixels } from '../src/slab-picture.js';

const u = (k: number) => `00000000-0000-0000-0000-${String(k).padStart(12, '0')}`;

describe('what a picture reads', () => {
  let asked: string[] = [];
  let width = 100;
  beforeEach(() => {
    asked = [];
    width = 100;
    // strips of 3 levels, 64 rows high with 8 rows of overlap; every chunk is missing, so it reads as no data
    vi.stubGlobal('fetch', async (url: string) => {
      const [, id, file] = url.match(/\/zarr\/[0-]+(\d+)\/(.*)$/)!;
      asked.push(`${id} ${file}`);
      const f = (l: number) => 2 ** l;
      if (file === '.zattrs')
        return Response.json({
          multiscales: [
            {
              datasets: [0, 1, 2].map((l) => ({
                path: String(l),
                coordinateTransformations: [
                  { type: 'scale', scale: [1, 1, f(l), f(l), f(l)] },
                  { type: 'translation', translation: [0, 0, 0, 56 * 4 * (+id! - 1), 0] },
                ],
              })),
            },
          ],
        });
      const za = /^(\d)\/\.zarray$/.exec(file!);
      if (za) {
        const k = 4 / f(+za[1]!);
        return Response.json({ shape: [1, 1, 32 * k, 64 * k, width * k], chunks: [1, 1, 32, 32, 32] });
      }
      return new Response(null, { status: 404 });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('the coarsest level only: two small files for each strip, and the chunks of the middle plane', async () => {
    const held = CHUNK_CACHE.bytes;
    const p = await slabPixels([u(1), u(2)]);
    expect([p!.width, p!.height]).toEqual([100, 120]);
    const files = (id: number) => asked.filter((a) => a.startsWith(`${id} `)).map((a) => a.slice(2));
    for (const id of [1, 2]) {
      expect(files(id).filter((f) => f.startsWith('.') || f.endsWith('.zarray'))).toEqual(['.zattrs', '2/.zarray']);
      expect(files(id).filter((f) => /^2\/0\/0\/0\/\d\/\d$/.test(f))).toHaveLength(2 * 4);
      expect(files(id)).toHaveLength(2 + 8);
    }
    expect(CHUNK_CACHE.bytes).toBe(held); // nothing is kept
  });
  it('none of a slab whose coarsest level is still large', async () => {
    width = 40_000;
    expect(await slabPixels([u(1), u(2)])).toBeNull();
    expect(asked.filter((a) => /\/0\/0\//.test(a))).toEqual([]);
  });
  it('a zarr that keeps nothing reads a chunk again, and shares one that is on its way', async () => {
    const z = new Zarr(u(1), false);
    await z.init('top');
    await Promise.all([z.chunk(2, 0, 0, 0), z.chunk(2, 0, 0, 0)]);
    await z.chunk(2, 0, 0, 0);
    expect(asked.filter((a) => a === '1 2/0/0/0/0/0')).toHaveLength(2);
    expect([z.bytes, z.cache.size]).toEqual([0, 0]);
  });
  it('gray from black to white between the 2nd and the 99.7th percentile, black where there is no data', () => {
    const v = Float32Array.from({ length: 1001 }, (_, i) => i); // 0: no data
    const { data } = gray(v, 1001, 1);
    const at = (i: number) => [...data.subarray(4 * i, 4 * i + 4)];
    expect([at(0), at(21), at(998), at(1000)]).toEqual([[0, 0, 0, 255], ...[0, 255, 255].map((g) => [g, g, g, 255])]);
    expect(at(509)[0]).toBe(127);
  });
});

describe("the page's side", () => {
  /** workers that do as `act` says with each request */
  function setup(act: (w: WorkerLike, m: { n: number; strips: string[] }, serial: number) => void, idleMs = 20, starts = true) {
    const seen = { started: 0, ended: 0, here: 0 };
    const start = (): WorkerLike => {
      const serial = ++seen.started;
      const w: WorkerLike = {
        onmessage: null,
        onerror: null,
        terminate: () => void seen.ended++,
        postMessage: (m) => {
          const { op } = m as { op: string };
          if (op === 'slab') setTimeout(() => act(w, m as never, serial), 1);
          else if (op === 'ping' && starts) setTimeout(() => say(w, { pong: true }), 0);
        },
      };
      return w;
    };
    const p = new SlabPictures(new Reader(start), idleMs, async () => (seen.here++, 'here'));
    return { p, seen };
  }
  const say = (w: WorkerLike, data: unknown) => w.onmessage!({ data } as MessageEvent);
  const crash = (w: WorkerLike) => w.onerror!({ message: '' } as ErrorEvent);

  it('one worker makes them, and it ends when none is wanted', async () => {
    const { p, seen } = setup((w, m) => say(w, { n: m.n, ok: true, value: `made ${m.strips[0]}` }));
    expect(await Promise.all([p.of(['a']), p.of(['b'])])).toEqual(['made a', 'made b']);
    expect(seen).toEqual({ started: 1, ended: 0, here: 0 });
    await vi.waitFor(() => expect(seen.ended).toBe(1));
    expect(await p.of(['c'])).toBe('made c');
    expect(seen.started).toBe(2);
  });
  it('a failure is that picture only; after one for lack of memory the next picture gets a new worker', async () => {
    const { p, seen } = setup((w, m) => {
      const message = { a: 'HTTP 503', b: 'Array buffer allocation failed' }[m.strips[0]!];
      if (message) say(w, { n: m.n, ok: false, name: 'Error', message });
      else setTimeout(() => say(w, { n: m.n, ok: true, value: 'made' }), 5);
    });
    const none = (s: string) => p.of([s]).catch((x: unknown) => outOfMemory(x));
    expect(await none('a')).toBe(false);
    expect(seen).toEqual({ started: 1, ended: 0, here: 0 });
    expect(await Promise.all([none('b'), p.of(['c'])])).toEqual([true, 'made']); // the one in work is not lost
    expect(seen).toEqual({ started: 1, ended: 1, here: 0 });
    expect(await p.of(['d'])).toBe('made');
    expect(seen.started).toBe(2);
  });
  it('where no worker starts, the page makes them', async () => {
    const { p, seen } = setup(crash, 20, false);
    expect(await Promise.all([p.of(['a']), p.of(['b'])])).toEqual(['here', 'here']);
    expect(await p.of(['c'])).toBe('here');
    expect(seen).toEqual({ started: 1, ended: 1, here: 3 });
    const none = new SlabPictures(
      new Reader(() => {
        throw new Error('no workers');
      }),
      20,
      async () => 'here',
    );
    expect(await none.of(['a'])).toBe('here');
  });
  it('a worker that ends at its very first picture has started all the same: the page does not take over', async () => {
    const { p, seen } = setup((w, m, serial) => (serial === 1 ? crash(w) : say(w, { n: m.n, ok: true, value: 'made' })));
    expect(await p.of(['a']).catch((e: unknown) => outOfMemory(e))).toBe(true);
    expect(await p.of(['a'])).toBe('made');
    expect(seen).toMatchObject({ started: 2, here: 0 });
  });
  it('a worker that ends at work is out of memory: its pictures are to be made again, in a new one', async () => {
    const { p, seen } = setup((w, m, serial) => {
      if (serial > 1 || m.strips[0] === 'a') say(w, { n: m.n, ok: true, value: 'made' });
      else if (m.strips[0] === 'b') crash(w);
    });
    expect(await p.of(['a'])).toBe('made');
    const both = await Promise.all(['b', 'c'].map((s) => p.of([s]).catch((e: unknown) => outOfMemory(e))));
    expect(both).toEqual([true, true]);
    expect(await p.of(['b'])).toBe('made');
    expect(seen).toMatchObject({ started: 2, here: 0 });
  });
});
