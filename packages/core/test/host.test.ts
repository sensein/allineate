// Page side of virtual volumes: the request handler, the worker message wiring, the slab volume, and the segmentation
// store that regenerates a volume from the parameters in its id (shared links).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ANSWER_MS,
  CLAIM,
  LINGER_MS,
  SERVE_TIMEOUT_MS,
  SegmentationStore,
  VolumeError,
  VolumeHost,
  claimRank,
  encodeParams,
  registerVolumeWorker,
  reloadAddress,
  replyText,
  segInfo,
  slabProvider,
  type ClaimRank,
  type LabelBlock,
  type SegBackend,
  type SegParams,
  type VolumeProvider,
  type WorkerMessage,
} from '../src/index.js';

const geom = {
  size: [128, 128, 16] as [number, number, number],
  res: [1000, 1000, 1000] as [number, number, number],
  vo: [10, 20, 0] as [number, number, number],
};
const fill = (v: number): VolumeProvider => ({
  info: vi.fn(async () => segInfo(geom)),
  chunk: vi.fn(async (_s, b) => new Uint32Array((b[1] - b[0]) * (b[3] - b[2]) * (b[5] - b[4])).fill(v)),
});
const host = (p: VolumeProvider | null, onError = vi.fn()) => new VolumeHost({ provider: () => p, claim: () => CLAIM.holds }, { onError });

describe('VolumeHost.serve', () => {
  it('answers info (cached) and chunks clipped to the volume', async () => {
    const p = fill(4);
    const h = host(p);
    const i = await h.serve({ which: 'seg', id: 'X', path: 'info' });
    expect(i.type).toBe('application/json');
    expect(JSON.parse(replyText(i)).scales[0].voxel_offset).toEqual([10, 20, 0]);
    const c = await h.serve({ which: 'seg', id: 'X', path: '0/74-202_20-84_0-16' }); // runs past the right edge (10 + 128 = 138)
    expect(c.status).toBe(200);
    expect(c.body.byteLength).toBe(64 * 64 * 16 * 4);
    expect(vi.mocked(p.chunk).mock.calls[0]![1]).toEqual([74, 138, 20, 84, 0, 16]);
    expect(p.info).toHaveBeenCalledTimes(1);
    expect(h.stats.get('seg:X')).toEqual({ requests: 2, errors: 0 });
  });
  it('turns every failure into an error reply and a UI message; never bytes', async () => {
    const onError = vi.fn();
    const bad: VolumeProvider = { info: async () => segInfo(geom), chunk: async () => new Uint32Array(5) };
    let r = await host(bad, onError).serve({ which: 'seg', id: 'X', path: '0/10-74_20-84_0-16' });
    expect(r.status).toBe(502);
    expect(onError).toHaveBeenLastCalledWith(expect.stringMatching(/^virtual volume request failed: .*expected 262144/));
    const throws: VolumeProvider = { info: async () => segInfo(geom), chunk: async () => Promise.reject(new Error('out of memory')) };
    r = await host(throws, onError).serve({ which: 'seg', id: 'X', path: '0/10-74_20-84_0-16' });
    expect([r.status, replyText(r)]).toEqual([500, 'out of memory']);
    const refuses: VolumeProvider = {
      info: async () => segInfo(geom),
      chunk: async () => Promise.reject(new VolumeError(403, 'needs approval')),
    };
    const quiet = vi.fn();
    expect((await host(refuses, quiet).serve({ which: 'seg', id: 'X', path: '0/10-74_20-84_0-16' })).status).toBe(403);
    expect(quiet).not.toHaveBeenCalled(); // waiting for approval is not a failure: the store asks for it once
    expect((await host(null).serve({ which: 'seg', id: 'X', path: 'info' })).status).toBe(404);
    expect((await host(fill(1)).serve({ which: 'seg', id: 'X', path: 'nonsense' })).status).toBe(404);
    expect((await host(fill(1)).serve({ which: 'seg', id: 'X', path: '1/0-1_0-1_0-1' })).status).toBe(404);
    expect((await host(fill(1)).serve({ which: 'seg', id: 'X', path: '0/500-564_0-64_0-16' })).status).toBe(404);
    const infoFails: VolumeProvider = {
      info: async () => Promise.reject(new Error('zarr unreachable')),
      chunk: async () => new Uint32Array(0),
    };
    const h = host(infoFails);
    expect((await h.serve({ which: 'seg', id: 'X', path: 'info' })).status).toBe(500);
    expect(h.stats.get('seg:X')!.lastError).toBe('zarr unreachable');
  });
  it('a read that failed after its retries answers 503 (so the viewer retries), with one UI notice per outage', async () => {
    const onError = vi.fn();
    const err = Object.assign(new Error('could not read 2 chunks; try again'), { transient: true });
    const down: VolumeProvider = { info: async () => segInfo(geom), chunk: async () => Promise.reject(err) };
    const h = host(down, onError);
    const rs = [];
    for (let x = 0; x < 3; x++) rs.push(await h.serve({ which: 'seg', id: 'X', path: '0/10-74_20-84_0-16' }));
    expect(rs.map((r) => r.status)).toEqual([503, 503, 503]);
    expect(onError).toHaveBeenCalledTimes(1);
  });
  describe('a request has one time limit (#442)', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());
    const chunk = { which: 'seg', id: 'X', path: '0/10-74_20-84_0-16' } as const;
    it('is answered with 503 when it is over, without a message, also when the work does not listen', async () => {
      const onError = vi.fn();
      let done!: (v: Uint32Array) => void;
      const work = new Promise<Uint32Array>((ok) => (done = ok));
      const p: VolumeProvider = { info: async () => segInfo(geom), chunk: vi.fn(() => work) };
      const h = host(p, onError);
      const first = h.serve(chunk);
      await vi.advanceTimersByTimeAsync(ANSWER_MS - 1000);
      const later = h.serve(chunk); // each has its own
      await vi.advanceTimersByTimeAsync(1000);
      expect((await first).status).toBe(503);
      expect(ANSWER_MS).toBeLessThan(SERVE_TIMEOUT_MS);
      const stopped = () => vi.mocked(p.chunk).mock.calls.map((c) => c[3]!.aborted);
      expect(stopped()).toEqual([false, false]); // the next request can join the work
      await vi.advanceTimersByTimeAsync(LINGER_MS);
      expect(stopped()).toEqual([true, false]);
      done(new Uint32Array(64 * 64 * 16)); // the work went on
      expect((await later).status).toBe(200);
      expect([onError.mock.calls.length, h.stats.get('seg:X')!.errors, vi.getTimerCount()]).toEqual([0, 0, 0]);
    });
    it('work that fails after that is no message and no error: the next request says it', async () => {
      const onError = vi.fn();
      let fail!: (e: Error) => void;
      const work = new Promise<Uint32Array>((_, no) => (fail = no));
      const h = host({ info: async () => segInfo(geom), chunk: () => work }, onError);
      const r = h.serve(chunk);
      await vi.advanceTimersByTimeAsync(ANSWER_MS);
      expect((await r).status).toBe(503);
      fail(new Error('broken'));
      await vi.advanceTimersByTimeAsync(0);
      expect([onError.mock.calls.length, h.stats.get('seg:X')!.errors, vi.getTimerCount()]).toEqual([0, 0, 0]);
    });
    it('a read that failed while the page was hidden is no message', async () => {
      const onError = vi.fn();
      const err = Object.assign(new Error('could not read'), { transient: true });
      const down: VolumeProvider = { info: async () => segInfo(geom), chunk: async () => Promise.reject(err) };
      let hidden = Date.now() + 5000;
      const h = new VolumeHost({ provider: () => down, claim: () => 3 }, { onError, wasHidden: (since) => hidden >= since });
      expect((await h.serve(chunk)).status).toBe(503);
      expect(onError).not.toHaveBeenCalled();
      hidden = -1;
      await h.serve(chunk);
      expect(onError).toHaveBeenCalledTimes(1);
    });
    it('requests that the service worker gave up on: one message for many, none when the page was hidden or shows another volume', async () => {
      const said: string[] = [];
      let hidden = false;
      let handler!: (ev: WorkerMessage) => void;
      const onNotice = vi.fn();
      const h = new VolumeHost(
        { provider: () => null, claim: () => 3 },
        { onError: (m) => said.push(m), wasHidden: () => hidden, shows: (_, id) => id === 'X' },
      );
      h.listen({ addEventListener: (_t, cb) => void (handler = cb), removeEventListener: () => {} }, onNotice);
      const gaveUp = (n: number, id = 'X') => {
        for (let i = 0; i < n; i++)
          handler({
            data: { kind: 'hw-volume-error', which: 'slab', id, path: `0/${i}`, status: 504, message: 'no answer in 290 s' },
            ports: [],
          });
      };
      gaveUp(20);
      gaveUp(5, 'Y');
      hidden = true;
      gaveUp(30);
      await vi.advanceTimersByTimeAsync(10_000);
      hidden = false;
      expect(said).toEqual(['20 parts of the view got no answer in time; the viewer asks again']);
      gaveUp(3); // soon after: they wait for the next message
      await vi.advanceTimersByTimeAsync(20_000);
      gaveUp(4);
      expect(said).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(40_000);
      expect(said.slice(1)).toEqual(['7 parts of the view got no answer in time; the viewer asks again']);
      await vi.advanceTimersByTimeAsync(100_000);
      gaveUp(1);
      await vi.advanceTimersByTimeAsync(2000);
      expect(said.slice(2)).toEqual(['one part of the view got no answer in time; the viewer asks again']);
      expect(onNotice).not.toHaveBeenCalled();
    });
  });
  it('answers the worker: claims, requests (body transferred) and error notices', async () => {
    const listeners: ((ev: WorkerMessage) => void)[] = [];
    const container = {
      addEventListener: (_t: 'message', cb: (ev: WorkerMessage) => void) => listeners.push(cb),
      removeEventListener: vi.fn(),
    };
    const h = new VolumeHost(
      { provider: () => fill(9), claim: (w) => (w === 'seg' ? CLAIM.inLayers : CLAIM.none) },
      { visible: () => true, focused: () => false },
    );
    const onNotice = vi.fn();
    const stop = h.listen(container, onNotice);
    const port = { postMessage: vi.fn() };
    listeners[0]!({ data: { kind: 'hw-claim', v: 1, which: 'seg', id: 'X' }, ports: [port] });
    expect(port.postMessage).toHaveBeenCalledWith({ kind: 'hw-claim-reply', v: 1, rank: CLAIM.inLayers, visible: true, focused: false });
    listeners[0]!({ data: { kind: 'virtual', v: 1, which: 'seg', ids: 'X', path: 'info' }, ports: [port] });
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledTimes(2));
    const [reply, transfer] = port.postMessage.mock.calls[1]!;
    expect(reply.status).toBe(200);
    expect(transfer).toEqual([reply.body]);
    listeners[0]!({ data: { kind: 'hw-volume-error', which: 'seg', id: 'X', status: 503, message: 'm' }, ports: [] });
    expect(onNotice).toHaveBeenCalledWith(expect.objectContaining({ status: 503 }));
    listeners[0]!({ data: 'junk', ports: [] });
    stop();
    expect(container.removeEventListener).toHaveBeenCalled();
  });
  it('a page with a token claims and serves only its own volume URLs, and listens only to its own worker (issue #73)', async () => {
    const TA = 'a'.repeat(32),
      TB = 'b'.repeat(32),
      SW = 'https://h/allineate/sw.js';
    const listeners: ((ev: WorkerMessage) => void)[] = [];
    const container = {
      addEventListener: (_t: 'message', cb: (ev: WorkerMessage) => void) => listeners.push(cb),
      removeEventListener: vi.fn(),
    };
    const p = fill(9);
    const h = new VolumeHost({ provider: () => p, claim: () => CLAIM.holds }, { token: TA, workerUrl: SW, visible: () => true });
    const onNotice = vi.fn();
    h.listen(container, onNotice);
    const port = { postMessage: vi.fn() };
    const send = (data: unknown, source: unknown = { scriptURL: SW }) => listeners[0]!({ data, ports: [port], source });
    // another service worker of the origin (another site under the same host), or no sender at all: ignored
    send({ kind: 'hw-claim', v: 1, which: 'seg', id: 'X', token: TA }, { scriptURL: 'https://h/other-site/sw.js' });
    send({ kind: 'virtual', v: 1, which: 'seg', ids: 'X', path: 'info', token: TA }, null);
    send({ kind: 'hw-volume-error', which: 'seg', id: 'X', status: 504, message: 'm', token: TA }, {});
    await new Promise((r) => setTimeout(r, 10));
    expect([
      port.postMessage.mock.calls.length,
      onNotice.mock.calls.length,
      (p.info as ReturnType<typeof vi.fn>).mock.calls.length,
    ]).toEqual([0, 0, 0]);
    // our worker: this page's token is claimed and served; another page's is not
    send({ kind: 'hw-claim', v: 1, which: 'seg', id: 'X', token: TA });
    send({ kind: 'hw-claim', v: 1, which: 'seg', id: 'X', token: TB });
    send({ kind: 'hw-claim', v: 1, which: 'seg', id: 'X' });
    expect(port.postMessage.mock.calls.map((c) => [c[0].rank, c[0].mine])).toEqual([
      [CLAIM.holds, true],
      [CLAIM.none, false],
      [CLAIM.none, false],
    ]);
    expect((await h.serve({ which: 'seg', id: 'X', path: 'info', token: TB })).status).toBe(421);
    expect((await h.serve({ which: 'seg', id: 'X', path: 'info', token: null })).status).toBe(421);
    expect((await h.serve({ which: 'seg', id: 'X', path: 'info', token: TA })).status).toBe(200);
    send({ kind: 'hw-volume-error', which: 'seg', id: 'X', status: 504, message: 'm', token: TB });
    send({ kind: 'hw-volume-error', which: 'seg', id: 'X', status: 504, message: 'm', token: TA });
    expect(onNotice).toHaveBeenCalledTimes(1);
    expect(onNotice).toHaveBeenCalledWith(expect.objectContaining({ token: TA }));
  });
  it('a page tells its token to its own worker only: hw-register when it starts, hw-who when the worker asks (issue #73)', async () => {
    const TA = 'a'.repeat(32),
      SW = 'https://h/allineate/sw.js';
    const setup = (scriptURL: string) => {
      const listeners: ((ev: WorkerMessage) => void)[] = [];
      const active = { scriptURL, postMessage: vi.fn() };
      const container = {
        addEventListener: (_t: 'message', cb: (ev: WorkerMessage) => void) => listeners.push(cb),
        removeEventListener: vi.fn(),
        ready: Promise.resolve({ active }),
      };
      new VolumeHost({ provider: () => null, claim: () => CLAIM.none }, { token: TA, workerUrl: SW }).listen(container);
      return { listeners, active };
    };
    const ours = setup(SW);
    const other = setup('https://h/other-site/sw.js'); // another worker controls the page (it never should): told nothing
    await new Promise((r) => setTimeout(r, 0));
    expect(ours.active.postMessage.mock.calls).toEqual([[{ kind: 'hw-register', v: 1, token: TA }]]);
    expect(other.active.postMessage).not.toHaveBeenCalled();
    const port = { postMessage: vi.fn() };
    ours.listeners[0]!({ data: { kind: 'hw-who', v: 1 }, ports: [port], source: { scriptURL: 'https://h/other-site/sw.js' } });
    expect(port.postMessage).not.toHaveBeenCalled();
    ours.listeners[0]!({ data: { kind: 'hw-who', v: 1 }, ports: [port], source: { scriptURL: SW } });
    expect(port.postMessage.mock.calls).toEqual([[{ kind: 'hw-who-reply', v: 1, token: TA }]]);
  });
  it('requests wait until the page has started (a shared link restores layers before the page exists), and claims do not', async () => {
    let started!: () => void;
    const ready = new Promise<void>((r) => (started = r));
    const p = fill(2);
    const h = new VolumeHost({ provider: () => p, claim: () => CLAIM.inLayers }, { ready });
    const r = h.serve({ which: 'seg', id: 'X', path: 'info' });
    await new Promise((res) => setTimeout(res, 20));
    expect(p.info).not.toHaveBeenCalled();
    expect(h.claimReply('seg', 'X').rank).toBe(CLAIM.inLayers);
    started();
    expect((await r).status).toBe(200);
  });
  it('a page that never finishes starting answers 503, and later requests are served once it does', async () => {
    vi.useFakeTimers();
    try {
      let started!: () => void;
      const h = new VolumeHost(
        { provider: () => fill(2), claim: () => CLAIM.holds },
        { ready: new Promise<void>((r) => (started = r)), readyTimeoutMs: 1000 },
      );
      const r = h.serve({ which: 'seg', id: 'X', path: 'info' });
      await vi.advanceTimersByTimeAsync(1001);
      expect([(await r).status, replyText(await r)]).toEqual([503, 'this page did not finish starting within 1 s']);
      started();
      expect((await h.serve({ which: 'seg', id: 'X', path: 'info' })).status).toBe(200);
      const broken = new VolumeHost(
        { provider: () => fill(2), claim: () => CLAIM.holds },
        { ready: Promise.reject(new Error('no registry')) },
      );
      expect(replyText(await broken.serve({ which: 'seg', id: 'X', path: 'info' }))).toBe('this page failed to start: no registry');
    } finally {
      vi.useRealTimers();
    }
  });
  it('claim rank of a page', () => {
    const urls = ['precomputed://http://h/virtual/seg/X.k1'];
    expect(claimRank('seg', 'X', { holds: true, urls: [], canCompute: false })).toBe(CLAIM.holds);
    expect(claimRank('seg', 'X.k2', { holds: false, urls, canCompute: false })).toBe(CLAIM.inLayers);
    expect(claimRank('seg', 'Y', { holds: false, urls, canCompute: false })).toBe(CLAIM.none);
    expect(claimRank('slab', 'a+b', { holds: false, urls, canCompute: true })).toBe(CLAIM.canCompute);
    // a backend may answer a VolumeClaim: the blocked flag reaches the worker; a throwing claim is "cannot serve"
    const blocked = new VolumeHost({ provider: () => null, claim: () => ({ rank: CLAIM.inLayers, blocked: true }) });
    expect(blocked.claimReply('seg', 'X')).toEqual(expect.objectContaining({ rank: CLAIM.inLayers, blocked: true }));
    expect(host(null).claimReply('seg', 'X')).not.toHaveProperty('blocked');
    const broken = new VolumeHost({
      provider: () => null,
      claim: () => {
        throw new Error('x');
      },
    });
    expect(broken.claimReply('seg', 'X').rank).toBe(CLAIM.none);
  });
});

describe('slab volume', () => {
  it('info from the pyramid, chunks as uint16 counts from log crops', async () => {
    const crop = vi.fn(async (_l: number, z0: number, z1: number, y0: number, y1: number, x0: number, x1: number) =>
      new Float32Array((z1 - z0) * (y1 - y0) * (x1 - x0)).fill(Math.log(11)),
    );
    const p = slabProvider(async () => ({ levels: [{ sp: [3, 2, 2], shape: [40, 300, 500] }], crop }));
    const h = new VolumeHost({ provider: () => p, claim: () => CLAIM.canCompute });
    const r = await h.serve({ which: 'slab', id: 'a+b', path: '0/384-512_256-384_32-64' });
    expect(crop).toHaveBeenCalledWith(0, 32, 40, 256, 300, 384, 500, undefined, expect.any(AbortSignal)); // clipped to the level shape
    expect(r.body.byteLength).toBe(116 * 44 * 8 * 2);
    expect(new Uint16Array(r.body)[0]).toBe(10);
  });
});

describe('segmentation store: regeneration from a link', () => {
  type P = SegParams & { level: number };
  const blocks = (v: number): LabelBlock[] => [{ x0: 0, x1: 4, y0: 0, y1: 4, z0: 0, z1: 1, lab: new Uint32Array(16).fill(v) }];
  const backend = (o: Partial<SegBackend<P>> = {}): SegBackend<P> => ({
    geometry: vi.fn(async () => ({
      size: [4, 4, 1] as [number, number, number],
      res: [1, 1, 1] as [number, number, number],
      vo: [2, 0, 0] as [number, number, number],
    })),
    compute: vi.fn(async () => blocks(8)),
    ...o,
  });
  const box = '0/0-6_0-4_0-1';
  const serve = (s: SegmentationStore<P>, id: string, path = box) =>
    new VolumeHost({ provider: (_w, i) => s.provider(i), claim: () => CLAIM.holds }).serve({ which: 'seg', id, path });

  it('a computed result is served from memory under its parameter id, at the voxel offset', async () => {
    const b = backend();
    const s = new SegmentationStore<P>(b, 'https://h/allineate/');
    const url = s.put({ kind: 'cells', level: 2 }, blocks(5));
    const id = encodeParams({ kind: 'cells', level: 2 });
    expect(url).toBe(`precomputed://https://h/allineate/virtual/seg/${id}`);
    expect(s.holds(id + '.k1')).toBe(true);
    const r = await serve(s, id + '.k1');
    expect(r.body.byteLength).toBe(4 * 4 * 4); // x 0-6 clipped to the volume (offset 2, size 4)
    expect(new Set(new Uint32Array(r.body))).toEqual(new Set([5]));
    expect(b.compute).not.toHaveBeenCalled();
  });
  it('kinds the page renders itself (painted labels) are served from `render`, never computed or kept', async () => {
    const render = vi.fn((p: P, bx: number[]) =>
      p.kind === 'trace' ? new Uint32Array((bx[1]! - bx[0]!) * (bx[3]! - bx[2]!) * (bx[5]! - bx[4]!)).fill(3) : null,
    );
    const b = backend({ render });
    const s = new SegmentationStore<P>(b, 'https://h/');
    const r = await serve(s, encodeParams({ kind: 'trace', level: 1 }) + '.r7');
    expect([r.status, new Set(new Uint32Array(r.body))]).toEqual([200, new Set([3])]);
    expect(render.mock.calls[0]![1]).toEqual([2, 6, 0, 4, 0, 1]); // clipped, global voxels
    expect(b.compute).not.toHaveBeenCalled();
    expect(s.holds(encodeParams({ kind: 'trace', level: 1 }))).toBe(false);
    expect(new Set(new Uint32Array((await serve(s, encodeParams({ kind: 'cells', level: 1 }))).body))).toEqual(new Set([8]));
  });
  it('a volume this page did not compute is regenerated once from its id, however many chunks are asked at once', async () => {
    const onRegenerate = vi.fn();
    const b = backend({ onRegenerate });
    const s = new SegmentationStore<P>(b, 'https://h/');
    const id = encodeParams({ kind: 'cells', level: 1 });
    const rs = await Promise.all([serve(s, id), serve(s, id), serve(s, id + '.zz')]);
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(b.compute).toHaveBeenCalledTimes(1);
    expect(vi.mocked(b.compute).mock.calls[0]![0]).toEqual({ kind: 'cells', level: 1 });
    expect(onRegenerate).toHaveBeenCalledTimes(1);
  });
  it('a link carrying code waits for approval: 403 (not empty labels), then runs once allowed', async () => {
    let ok = false;
    const onBlocked = vi.fn();
    const b = backend({ allowed: () => ok, onBlocked });
    const s = new SegmentationStore<P>(b, 'https://h/');
    const id = encodeParams({ kind: 'py', level: 0, code: 'print(1)' });
    const r = await serve(s, id);
    expect(r.status).toBe(403);
    expect(replyText(r)).toMatch(/approve/);
    expect(onBlocked).toHaveBeenCalledWith(id, expect.objectContaining({ kind: 'py' }));
    expect((await serve(s, id, 'info')).status).toBe(200); // geometry needs no code
    ok = true;
    expect((await serve(s, id + '.k2')).status).toBe(200);
  });
  it('a failed run is reported (not retried per chunk) until invalidated', async () => {
    const b = backend({ compute: vi.fn(async () => Promise.reject(new Error('no WebGPU'))) });
    const s = new SegmentationStore<P>(b, 'https://h/');
    const id = encodeParams({ kind: 'cells', level: 0 });
    expect(replyText(await serve(s, id))).toBe('no WebGPU');
    expect((await serve(s, id)).status).toBe(500);
    expect(b.compute).toHaveBeenCalledTimes(1);
    expect(s.invalidate(id)).toEqual([id]);
    await serve(s, id);
    expect(b.compute).toHaveBeenCalledTimes(2);
  });
  it('keeps the last five results; an older one is regenerated when asked again', async () => {
    const b = backend();
    const s = new SegmentationStore<P>(b, 'https://h/');
    const ids = [0, 1, 2, 3, 4, 5].map((level) => SegmentationStore.idOf({ kind: 'cells', level }));
    ids.forEach((_, level) => s.put({ kind: 'cells', level }, blocks(level)));
    expect(s.holds(ids[0]!)).toBe(false);
    expect(s.results.size).toBe(5);
    await serve(s, ids[0]!);
    expect(b.compute).toHaveBeenCalledTimes(1);
  });
  it('keeps the result of every displayed layer, however many (panning never recomputes or re-runs Python)', async () => {
    const shown = new Set<string>();
    const b = backend({
      displayed: () => [
        'precomputed://https://h/virtual/slab/a+b',
        ...[...shown].map((id) => `precomputed://https://h/virtual/seg/${id}.s1`),
      ],
    });
    const s = new SegmentationStore<P>(b, 'https://h/'); // MAX_SEG_RESULTS = 5
    const ids = [0, 1, 2, 3, 4, 5, 6, 7].map((level) => SegmentationStore.idOf({ kind: level % 2 ? 'py' : 'cells', level }));
    ids.forEach((id) => shown.add(id));
    s.put({ kind: 'cells', level: 0 }, blocks(1)); // computed here, the rest come from a link
    for (let pan = 0; pan < 3; pan++) for (const id of ids) expect((await serve(s, id + '.s1')).status).toBe(200);
    expect(b.compute).toHaveBeenCalledTimes(7); // each regenerated once
    expect(s.results.size).toBe(8);
    shown.delete(ids[0]!);
    shown.delete(ids[1]!); // two layers removed from the view: the next result drops them (least recently used first)
    s.put({ kind: 'cells', level: 99 }, blocks(2));
    expect([s.holds(ids[0]!), s.holds(ids[1]!), s.results.size]).toEqual([false, false, 7]);
  });
  it('claims: computed kinds held > shown (blocked while waiting for approval) > none; painted kinds only for the exact URL', async () => {
    const approved = new Set<string>();
    let doc = 'd1';
    const b = backend({
      allowed: (id, p) => p.kind !== 'py' || approved.has(id),
      sessionLabels: (p) => (p.kind === 'trace' ? p['doc'] === doc : null),
    });
    const s = new SegmentationStore<P>(b, 'https://h/');
    const cells = SegmentationStore.idOf({ kind: 'cells', level: 0 });
    const py = SegmentationStore.idOf({ kind: 'py', level: 0, code: 'x' });
    const tr = SegmentationStore.idOf({ kind: 'trace', level: 0, doc: 'd1' });
    const urls = [cells + '.s1', py + '.s1', tr + '.n1-3'].map((id) => s.sourceUrl(id));
    expect(s.claim(cells + '.s9', urls)).toEqual({ rank: CLAIM.inLayers }); // shown (any stamp): would regenerate it
    expect(s.claim(py + '.s1', urls)).toEqual({ rank: CLAIM.inLayers, blocked: true });
    expect(s.claim(py + '.s1', [])).toEqual({ rank: CLAIM.none });
    approved.add(py);
    expect(s.claim(py + '.s1', urls)).toEqual({ rank: CLAIM.inLayers });
    s.put({ kind: 'cells', level: 0 }, blocks(1));
    expect(s.claim(cells, [])).toEqual({ rank: CLAIM.holds });
    expect(s.claim(tr + '.n1-3', urls)).toEqual({ rank: CLAIM.holds }); // its own labels, exact URL
    expect(s.claim(tr + '.n2-1', urls)).toEqual({ rank: CLAIM.canCompute }); // another revision of its document: lowest
    doc = 'other';
    expect(s.claim(tr + '.n1-3', urls)).toEqual({ rank: CLAIM.inLayers }); // a link's labels it would rebuild
    expect(s.claim(tr + '.n2-1', urls)).toEqual({ rank: CLAIM.none });
    expect(s.claim('garbage!', urls)).toEqual({ rank: CLAIM.none });
  });
  it('a page picked on a claim it no longer has answers 421 (the worker asks the pages again)', async () => {
    let shown: string[] = [];
    let doc = 'd1';
    const render = vi.fn((p: P, bx: number[]) =>
      p.kind === 'trace' ? new Uint32Array((bx[1]! - bx[0]!) * (bx[3]! - bx[2]!) * (bx[5]! - bx[4]!)).fill(3) : null,
    );
    const b = backend({ displayed: () => shown, render, sessionLabels: (p) => (p.kind === 'trace' ? p['doc'] === doc : null) });
    const s = new SegmentationStore<P>(b, 'https://h/');
    const h = new VolumeHost({ provider: (_w, i) => s.provider(i), claim: (_w, i) => s.claim(i, shown) });
    const at = (id: string, rank?: ClaimRank, path = box) => h.serve({ which: 'seg', id, path }, rank);
    const id = SegmentationStore.idOf({ kind: 'cells', level: 3 });
    shown = [s.sourceUrl(id + '.s0')];
    expect((await at(id + '.s1', CLAIM.inLayers)).status).toBe(200); // shown (any stamp): regenerated
    shown = [];
    expect((await at(id + '.s1', CLAIM.holds)).status).toBe(200); // still held
    s.invalidate(id); // dropped, and the layer is gone
    expect((await at(id + '.s1', CLAIM.holds)).status).toBe(421);
    expect((await at(id + '.s1', CLAIM.holds, 'info')).status).toBe(421);
    expect((await at(id + '.s1')).status).toBe(200); // no claim to check (a direct request): served as before
    expect(b.compute).toHaveBeenCalledTimes(2);
    const tr = SegmentationStore.idOf({ kind: 'trace', level: 0, doc: 'd1' });
    shown = [s.sourceUrl(tr + '.n1-2')];
    expect((await at(tr + '.n1-2', CLAIM.holds)).status).toBe(200); // its own labels, the revision in the view
    expect((await at(tr + '.n1-1', CLAIM.holds)).status).toBe(421); // remembered for a revision it painted over
    expect((await at(tr + '.n1-1', CLAIM.canCompute)).status).toBe(200); // ... asked again when no page shows that URL
    doc = 'd2';
    expect((await at(tr + '.n1-1', CLAIM.canCompute)).status).toBe(421); // another document: not here at all
  });
  it('a refusal elsewhere asks for approval here too, once the page may not run it either', async () => {
    const approved = new Set<string>();
    const onBlocked = vi.fn();
    const s = new SegmentationStore<P>(backend({ allowed: (id) => approved.has(id), onBlocked }), 'https://h/');
    const py = SegmentationStore.idOf({ kind: 'py', level: 0, code: 'x' });
    expect([s.blocked(py + '.s1'), s.noteRefused(py + '.s1')]).toEqual([true, true]);
    expect(onBlocked).toHaveBeenCalledWith(py, expect.objectContaining({ kind: 'py' }));
    approved.add(py);
    expect([s.blocked(py + '.s1'), s.noteRefused(py + '.s1')]).toEqual([false, false]);
    expect(s.noteRefused('garbage!')).toBe(false);
    expect(onBlocked).toHaveBeenCalledTimes(1);
  });
  it('not a segmentation id: 404', async () => {
    const s = new SegmentationStore<P>(backend(), 'https://h/');
    expect((await serve(s, 'garbage!', 'info')).status).toBe(404);
    expect((await serve(s, encodeParams([1, 2]), 'info')).status).toBe(404);
    expect(() => SegmentationStore.paramsOf(encodeParams({ nokind: 1 }))).toThrow();
  });
});

describe('worker registration', () => {
  it('reloads at the address with the virtual volume, also when the hash has just lost its layers', () => {
    const link =
      'https://h/a/ng/index.html#!%7B%22layers%22:%5B%22https:%2F%2Fh%2Fa%2Fvirtual%2F' + '0'.repeat(32) + '%2Fslab%2Fx%22%5D%7D';
    const bare = 'https://h/a/ng/index.html#!%7B%22layout%22:%22xy%22%7D';
    expect(reloadAddress(link, link)).toBe(link);
    expect(reloadAddress(bare, link)).toBe(link);
    expect(reloadAddress(link + '&moved', link)).toBe(link + '&moved'); // where the page is now counts first
    expect(reloadAddress(bare, bare)).toBeNull();
    expect(reloadAddress(bare)).toBeNull();
  });
  it('reloads once when a page opened from a link is not controlled yet', async () => {
    const reload = vi.fn();
    const c = { register: vi.fn(async () => ({})), ready: Promise.resolve({}), controller: null };
    expect(await registerVolumeWorker(c, '/sw.js', { shouldReload: () => true, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    const own = { scriptURL: 'https://h/allineate/pr-7/sw.js' };
    expect(await registerVolumeWorker({ ...c, controller: own }, own.scriptURL, { shouldReload: () => true, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    // a preview page first opened under the production worker (it leaves the preview alone): not controlled, so it reloads
    const prod = { scriptURL: 'https://h/allineate/sw.js' };
    expect(await registerVolumeWorker({ ...c, controller: prod }, own.scriptURL, { shouldReload: () => true, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
    // claimed by the worker during registration: its earlier requests still missed the worker, so it reloads
    const claimed = { register: vi.fn(async () => ({})), ready: Promise.resolve({}), controller: null as { scriptURL: string } | null };
    claimed.register.mockImplementation(async () => ((claimed.controller = own), {}));
    expect(await registerVolumeWorker(claimed, own.scriptURL, { shouldReload: () => true, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(3);
    expect(
      await registerVolumeWorker({ ...c, register: async () => Promise.reject(new Error('insecure')) }, '/sw.js', {
        shouldReload: () => true,
        reload,
      }),
    ).toBe(false);
  });
  it('reloads once the worker it registered is active, not when container.ready settled for another worker (#73, #142)', async () => {
    // a preview page first opened under the production worker: the volume host read container.ready at start (to send the
    // page token), so it settled on the production registration; a reload before the preview's worker is active lands under
    // the production worker again, and the one-time reload is spent
    const reload = vi.fn();
    const prod = { scriptURL: 'https://h/allineate/sw.js' };
    const listeners: (() => void)[] = [];
    const installing = { state: 'installing', addEventListener: (_t: 'statechange', f: () => void) => void listeners.push(f) };
    const reg: { active: unknown; installing: typeof installing | null; waiting: null } = { active: null, installing, waiting: null };
    const c = { register: vi.fn(async () => reg), ready: Promise.resolve({ active: prod }), controller: prod };
    const done = registerVolumeWorker(c, 'https://h/allineate/pr-7/sw.js', { shouldReload: () => true, reload });
    await new Promise((r) => setTimeout(r, 0));
    expect(reload).not.toHaveBeenCalled();
    installing.state = 'activating';
    for (const f of listeners) f();
    await new Promise((r) => setTimeout(r, 0));
    expect(reload).not.toHaveBeenCalled();
    installing.state = 'activated';
    reg.active = installing;
    for (const f of listeners) f();
    expect(await done).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it('a worker that fails to install: no reload', async () => {
    const reload = vi.fn();
    const installing = { state: 'installing', addEventListener: (_t: 'statechange', f: () => void) => void setTimeout(f, 0) };
    const c = { register: vi.fn(async () => ({ active: null, installing, waiting: null })), controller: null };
    const done = registerVolumeWorker(c, '/sw.js', { shouldReload: () => true, reload });
    installing.state = 'redundant';
    expect(await done).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
