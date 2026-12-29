// Which chunk is read first (packages/app/site/zarr.js LINE): the coarsest level, then who came first; and a chunk that nobody waits for any more
// is not read at all, from Neuroglancer's request through the service worker to the archive.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LINE, Line, Slab, Zarr } from '@legacy/zarr.js';
import { Wanted, pixelSize } from '../src/wanted.js';
import { ANSWER_MS, LINGER_MS, VolumeHost, slabProvider, type PortLike, type VolumeProvider, type WorkerMessage } from '../src/host.js';
import { slabInfo } from '../src/volumes.js';

const slabInfoOf = () => slabInfo([{ shape: [1, 1, 1], sp: [1, 1, 1] }]);
const later = () => {
  let go!: () => void;
  const p = new Promise<void>((r) => (go = r));
  return { p, go };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('the line to the archive', () => {
  it('reads the coarsest level first, then in the order asked', async () => {
    const line = new Line(1);
    const first = later();
    const order: string[] = [];
    const read = (level: number, name: string) => line.go(level, async () => void order.push(name));
    const all = [
      line.go(2, () => first.p),
      read(2, 'fine 1'),
      read(2, 'fine 2'),
      read(6, 'coarse 1'),
      read(3, 'middle'),
      read(6, 'coarse 2'),
    ];
    first.go();
    await Promise.all(all);
    expect(order).toEqual(['coarse 1', 'coarse 2', 'middle', 'fine 1', 'fine 2']);
    expect([line.run, line.q.length]).toEqual([0, 0]);
  });
  it('a read that is given up leaves the line, and the others go on', async () => {
    const line = new Line(1);
    const first = later();
    const gone = new AbortController();
    const fn = vi.fn(async () => {});
    const a = line.go(2, () => first.p);
    const b = line.go(2, fn, gone.signal).catch((e: Error) => e.name);
    const c = line.go(2, async () => 'c');
    gone.abort();
    expect(await b).toBe('AbortError');
    first.go();
    await a;
    expect(await c).toBe('c');
    expect(fn).not.toHaveBeenCalled();
    expect(line.run).toBe(0);
  });
});

/** two strips of 8 x 64 x 64 voxels at two levels; the archive never answers unless told to */
function slab() {
  const ids = ['a', 'b'].map((k) => `00000000-0000-0000-0000-00000000000${k}`);
  const s = new Slab(ids);
  s.members.forEach((m: Zarr, i: number) => {
    m.levels = [
      { path: '0', shape: [8, 64, 64], chunks: [8, 16, 16], sp: [1, 1, 1], tr: [0, 60 * i, 0] },
      { path: '1', shape: [4, 32, 32], chunks: [8, 16, 16], sp: [2, 2, 2], tr: [0, 60 * i, 0] },
    ];
    m.top = 1;
    m.init = async () => {};
  });
  return s;
}
const urls: string[] = [];
const stopped: string[] = [];
const archive = (answers: boolean) =>
  vi.stubGlobal('fetch', (url: string, o: { signal: AbortSignal }) => {
    const at = url.split('/zarr/')[1]!.slice(35);
    urls.push(at);
    if (answers) return Promise.resolve(new Response(null, { status: 404 }));
    return new Promise((_, no) =>
      o.signal.addEventListener('abort', () => {
        stopped.push(at);
        no(new Error('stopped'));
      }),
    );
  });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  urls.length = stopped.length = 0;
});

describe('a slab', () => {
  it('previews its whole coarsest level', async () => {
    archive(true);
    const s = slab();
    await s.init();
    await s.preview(0, 32);
    expect(urls).toHaveLength(8); // 2 strips of 2 x 2 chunks
    expect(urls.every((u) => /^[ab]\/1\//.test(u))).toBe(true);
  });
  it('stops reading a chunk that the worker says nobody waits for', async () => {
    archive(false);
    const s = slab();
    await s.init();
    const said: string[] = [];
    const host = new VolumeHost({ provider: () => slabProvider(async () => s), claim: () => 3 }, { onError: (m) => said.push(m) });
    let handler!: (ev: WorkerMessage) => void;
    host.listen({ addEventListener: (_t, cb) => void (handler = cb), removeEventListener: () => {} });
    const reply = later();
    let status = 0;
    const port: PortLike = {
      postMessage: (r) => {
        status = (r as { status: number }).status;
        reply.go();
      },
    };
    handler({ data: { kind: 'virtual', which: 'slab', ids: 'x', path: '0/0-64_0-32_0-8', rank: 3 }, ports: [port] });
    await tick();
    expect(urls).toHaveLength(8); // 4 x 2 chunks
    port.onmessage!({ data: { kind: 'hw-cancel' } } as MessageEvent);
    await reply.p;
    expect(status).toBe(499);
    expect(stopped).toHaveLength(8);
    expect(said).toEqual([]); // no message for the person
    expect([...host.stats.values()].map((q) => q.errors)).toEqual([0]);
    await tick();
    expect(LINE.run).toBe(0);
  });
});

describe('chunks that no view needs', () => {
  const until = async (f: () => boolean) => {
    for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 2));
  };
  it('are put aside when the view goes to a coarser level, and read when it comes back', async () => {
    let px: number | null = 4;
    const w = new Wanted(() => px, 1);
    let runs = 0;
    let stops = 0;
    const got = w.read(4, (signal) => {
      runs++;
      if (runs === 2) return Promise.resolve('chunk');
      return new Promise<string>((_, no) => signal.addEventListener('abort', () => (stops++, no(new Error('stopped')))));
    });
    await until(() => runs === 1);
    px = 128;
    await until(() => stops === 1);
    await new Promise((r) => setTimeout(r, 10));
    expect([runs, stops]).toEqual([1, 1]);
    px = 5;
    expect(await got).toBe('chunk');
  });
  it('are asked again later after a long wait, without a message, and given up when nobody asks', async () => {
    vi.useFakeTimers();
    const said = vi.fn();
    let px = 4;
    const w = new Wanted(() => px, 1);
    const run = (signal: AbortSignal) =>
      new Promise<Uint16Array>((_, no) => {
        signal.addEventListener('abort', () => no(new Error('stopped')));
        px = 1000;
      });
    const provider: VolumeProvider = { info: async () => slabInfoOf(), chunk: (_s, _b, _i, signal) => w.read(4, run, signal) };
    const host = new VolumeHost({ provider: () => provider, claim: () => 3 }, { onError: said });
    const got = host.serve({ which: 'slab', id: 'x', path: '0/0-1_0-1_0-1' });
    await vi.advanceTimersByTimeAsync(ANSWER_MS);
    expect((await got).status).toBe(503);
    expect(vi.getTimerCount()).toBeGreaterThan(0); // it still waits to be put back
    await vi.advanceTimersByTimeAsync(LINGER_MS + 10);
    expect([said.mock.calls.length, vi.getTimerCount()]).toEqual([0, 0]);
  });
  it('one that is given up while it is put aside ends at once, and is not read when a view needs it later', async () => {
    let px = 4;
    const w = new Wanted(() => px, 1);
    const run = vi.fn((signal: AbortSignal) => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('stopped')))));
    const gone = new AbortController();
    const got = w.read(4, run, gone.signal).catch((e: Error) => e.message);
    await until(() => run.mock.calls.length === 1);
    px = 128;
    await until(() => run.mock.calls[0]![0].aborted);
    await tick();
    gone.abort();
    expect(await got).toBe('no view needs this level now');
    px = 4;
    await new Promise((r) => setTimeout(r, 10));
    expect(run).toHaveBeenCalledTimes(1);
  });
  it('one that no view needed when it was asked for is read: somebody else asked for it', async () => {
    const w = new Wanted(() => 1000, 1);
    let stopped = false;
    const got = w.read(4, async (signal) => {
      await new Promise((r) => setTimeout(r, 10));
      stopped = signal.aborted;
      return 'chunk';
    });
    expect(await got).toBe('chunk');
    expect(stopped).toBe(false);
  });
  it('a failed read is a failure, and nothing is put aside when the size of a pixel is not known', async () => {
    const w = new Wanted(() => null, 1);
    await expect(
      w.read(0.001, () => Promise.reject(new Error('no'))),
      'the error of the read',
    ).rejects.toThrow('no');
  });
  it('the most enlarged cross-section counts', () => {
    const panel = (vx: number) => ({
      sliceView: {
        projectionParameters: {
          value: { invViewMatrix: [0, vx, 0], displayDimensionRenderInfo: { displayDimensionScales: [1, 3.6e-6, 1] } },
        },
      },
    });
    expect(pixelSize({ display: { panels: [panel(10), {}, panel(2)] } })).toBeCloseTo(7.2);
    expect(pixelSize({ display: { panels: [{}] } })).toBeNull();
    expect(pixelSize({ display: { panels: [panel(2), { sliceView: {} }] } })).toBeNull();
  });
  it('a 3-D panel: its cross-sections count, and with volume rendering nothing is put aside', () => {
    const slice = (vx: number) => ({
      projectionParameters: { value: { invViewMatrix: [vx, 0, 0], displayDimensionRenderInfo: { displayDimensionScales: [1e-6, 1, 1] } } },
    });
    const deep = { sliceViews: new Map([[slice(50), false], [slice(3), true]] as const) }; // prettier-ignore
    const display = { panels: [{ sliceView: slice(50) }, deep] };
    const layers = (value: number) => ({ managedLayers: [{ layer: null }, { layer: { volumeRenderingMode: { value } } }] });
    expect(pixelSize({ display, layerManager: layers(0) })).toBeCloseTo(3);
    expect(pixelSize({ display, layerManager: layers(1) })).toBeNull();
    expect(pixelSize({ display: { panels: [{ sliceView: slice(50) }] }, layerManager: layers(1) })).toBeCloseTo(50);
  });
});
