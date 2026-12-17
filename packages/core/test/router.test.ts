// Service-worker routing with fake pages: each request goes to the page that owns the volume, and every failure is an
// error response (and a notice to the pages), never bytes.
import { describe, expect, it, vi } from 'vitest';
import {
  CLAIM,
  SegmentationStore,
  VolumeError,
  VolumeHost,
  chunkReply,
  errorReply,
  jsonReply,
  replyText,
  segInfo,
  type ClaimRank,
  type SegParams,
  type VolumeKind,
  type VolumeProvider,
  type VolumeReply,
  type VolumeRequest,
} from '../src/index.js';
import { createRouter, type ClientLike, type RouterEnv } from '../src/router.js';

type Handler = (msg: { kind: string; which: VolumeKind; id?: string; ids?: string; path?: string; rank?: ClaimRank }) => unknown;
interface FakePage extends ClientLike {
  handle: Handler;
  claims: number;
  serves: number;
  notices: unknown[];
}

function page(id: string, handle: Handler, url = `http://h/ng/index.html#${id}`): FakePage {
  const p: FakePage = {
    id,
    url,
    handle,
    claims: 0,
    serves: 0,
    notices: [],
    postMessage: (m: unknown) => void p.notices.push(m),
  };
  return p;
}

/** A page whose answers come from a real VolumeHost (the page-side code) with the given claims and providers. */
function hostPage(
  id: string,
  claims: Record<string, ClaimRank>,
  providers: Record<string, VolumeProvider> = {},
  o: { visible?: boolean } = {},
) {
  const host = new VolumeHost(
    {
      claim: (which, vid) => claims[`${which}:${vid.split('.')[0]}`] ?? CLAIM.none,
      provider: (which, vid) => providers[`${which}:${vid.split('.')[0]}`] ?? null,
    },
    { visible: () => o.visible ?? false, onError: vi.fn() },
  );
  const p = page(id, async (m) => {
    if (m.kind === 'hw-claim') {
      p.claims++;
      return host.claimReply(m.which, m.id!);
    }
    p.serves++;
    return host.serve({ which: m.which, id: m.ids!, path: m.path! }, m.rank);
  });
  return Object.assign(p, { host });
}

function env(pages: FakePage[]) {
  let t = 0;
  const live = pages;
  const e: RouterEnv & { t(): number } = {
    windows: async () => [...live],
    get: async (id) => live.find((p) => p.id === id),
    ask: async (c, msg) => {
      const r = await (c as FakePage).handle(msg as Parameters<Handler>[0]);
      if (r instanceof Error) throw r;
      return r;
    },
    sleep: async (ms) => void (t += ms),
    now: () => t,
    t: () => t,
  };
  return e;
}

/** a 64 x 64 x 16 uint32 segmentation filled with `v` */
const segVolume = (v: number): VolumeProvider => ({
  info: async () => segInfo({ size: [256, 256, 32], res: [1000, 1000, 1000], vo: [0, 0, 0] }),
  chunk: async (_s, b) => new Uint32Array((b[1] - b[0]) * (b[3] - b[2]) * (b[5] - b[4])).fill(v),
});
const chunk = (id: string, which: VolumeKind = 'seg'): VolumeRequest => ({ which, id, path: '0/0-64_0-64_0-16' });
const info = (id: string, which: VolumeKind = 'seg'): VolumeRequest => ({ which, id, path: 'info' });

describe('routing to the owning page', () => {
  it("two tabs: tab B's segmentation is served by B, not by the tab that comes first; one claim round per volume id", async () => {
    const A = hostPage('A', {}, {}, { visible: true });
    const B = hostPage('B', { 'seg:X': CLAIM.holds }, { 'seg:X': segVolume(7) });
    const r = createRouter(env([A, B]));
    expect((await r.route(info('X.k1'))).status).toBe(200);
    const c = await r.route(chunk('X.k1'));
    expect(c.status).toBe(200);
    expect(new Uint32Array(c.body)[0]).toBe(7);
    expect(r.ownerOf({ which: 'seg', id: 'X.k1' })).toBe('B');
    expect(A.serves).toBe(0);
    expect(B.claims).toBe(1);
    await r.route(chunk('X.k1'));
    expect(B.claims).toBe(1);
    await r.route(chunk('X.k2')); // a new stamp (regenerated, or a new paint revision) is claimed again
    expect(B.claims).toBe(2);
  });
  it('a page holding the result beats a page that would regenerate it; equal claims go to the requesting window', async () => {
    const A = hostPage('A', { 'seg:X': CLAIM.inLayers, 'slab:S': CLAIM.canCompute }, { 'seg:X': segVolume(1), 'slab:S': segVolume(1) });
    const B = hostPage('B', { 'seg:X': CLAIM.holds, 'slab:S': CLAIM.canCompute }, { 'seg:X': segVolume(2), 'slab:S': segVolume(2) });
    const r = createRouter(env([A, B]));
    expect(new Uint32Array((await r.route(chunk('X'), 'A')).body)[0]).toBe(2);
    expect(new Uint32Array((await r.route(chunk('S', 'slab'), 'B')).body)[0]).toBe(2);
  });
  it('only Neuroglancer pages are asked (the shell page has no host)', async () => {
    const shell = page(
      'shell',
      () => {
        throw new Error('should not be asked');
      },
      'http://h/index.html',
    );
    const B = hostPage('B', { 'seg:X': CLAIM.holds }, { 'seg:X': segVolume(3) });
    expect((await createRouter(env([shell, B])).route(chunk('X'))).status).toBe(200);
  });
  it('re-claims when the owner page is closed, or answers 421 (it no longer has the volume)', async () => {
    const A = hostPage('A', { 'seg:X': CLAIM.inLayers }, { 'seg:X': segVolume(1) });
    const B = hostPage('B', { 'seg:X': CLAIM.holds }, { 'seg:X': segVolume(2) });
    const pages: FakePage[] = [A, B];
    const r = createRouter(env(pages));
    await r.route(chunk('X'));
    pages.splice(1, 1); // B closed
    expect(new Uint32Array((await r.route(chunk('X'))).body)[0]).toBe(1);
    const C = page('C', (m) =>
      m.kind === 'hw-claim' ? { kind: 'hw-claim-reply', v: 1, rank: 3, visible: true, focused: true } : errorReply(421, 'gone'),
    );
    pages.splice(0, 1, C); // A replaced by a page that claims, then says it no longer has it
    const res = await createRouter(env(pages)).route(chunk('X'));
    expect(res.status).toBe(503);
  });
  it('waits for a page that is still loading or busy, then routes to it', async () => {
    let n = 0;
    const B = page('B', (m) => {
      if (m.kind === 'hw-claim')
        return ++n < 4 ? new Error('no answer in 1 s') : { kind: 'hw-claim-reply', v: 1, rank: 3, visible: true, focused: false };
      return chunkReply(new Uint32Array(64 * 64 * 16).fill(5));
    });
    const e = env([B]);
    const res = await createRouter(e).route(chunk('X'));
    expect(res.status).toBe(200);
    expect(n).toBe(4);
  });
});

describe('errors are responses (and notices), never bytes', () => {
  it('nobody owns the volume: 503 after the wait, every hook page is told', async () => {
    const A = hostPage('A', {});
    const B = hostPage('B', {});
    const e = env([A, B]);
    const res = await createRouter(e, { waitForOwnerMs: 5000 }).route(chunk('X'));
    expect(res.status).toBe(503);
    expect(replyText(res)).toMatch(/no open page can serve seg volume/);
    expect(e.t()).toBeGreaterThanOrEqual(5000);
    expect(A.notices).toEqual([expect.objectContaining({ kind: 'hw-volume-error', which: 'seg', id: 'X', status: 503 })]);
    expect(B.notices).toHaveLength(1);
  });
  it('the owner stops answering: 504, and the next request asks again', async () => {
    let claims = 0;
    const B = page('B', (m) =>
      m.kind === 'hw-claim'
        ? (claims++, { kind: 'hw-claim-reply', v: 1, rank: 3, visible: true, focused: true })
        : new Error('no answer in 1800 s'),
    );
    const r = createRouter(env([B]));
    const res = await r.route(chunk('X'));
    expect(res.status).toBe(504);
    expect(B.notices).toHaveLength(1);
    await r.route(chunk('X'));
    expect(claims).toBe(2);
  });
  it('a page that answers a chunk with text (status 200) gets a 502, not labels', async () => {
    const B = page('B', (m) => {
      if (m.kind === 'hw-claim') return { kind: 'hw-claim-reply', v: 1, rank: 3, visible: true, focused: true };
      if (m.path === 'info') return jsonReply(segInfo({ size: [256, 256, 32], res: [1, 1, 1], vo: [0, 0, 0] }));
      return { status: 200, type: 'text/plain', body: new TextEncoder().encode('TypeError: x is undefined').buffer };
    });
    const r = createRouter(env([B]));
    await r.route(info('X'));
    const res = await r.route(chunk('X'));
    expect(res.status).toBe(502);
  });
  it('a short binary chunk is caught once the info is known', async () => {
    const B = page('B', (m): VolumeReply | object => {
      if (m.kind === 'hw-claim') return { kind: 'hw-claim-reply', v: 1, rank: 3, visible: true, focused: true };
      if (m.path === 'info') return jsonReply(segInfo({ size: [256, 256, 32], res: [1, 1, 1], vo: [0, 0, 0] }));
      return chunkReply(new Uint32Array(10));
    });
    const r = createRouter(env([B]));
    await r.route(info('X'));
    expect(replyText(await r.route(chunk('X')))).toMatch(/expected 262144/);
  });
  it("a page's own error is passed on and the other Neuroglancer pages are told (the owner has shown it already)", async () => {
    const A = hostPage('A', {});
    const failing: VolumeProvider = { info: segVolume(0).info, chunk: async () => Promise.reject(new Error('WebGPU device lost')) };
    const B = hostPage('B', { 'seg:X': CLAIM.holds }, { 'seg:X': failing });
    const res = await createRouter(env([A, B])).route(chunk('X'));
    expect(res.status).toBe(500);
    expect(replyText(res)).toBe('WebGPU device lost');
    expect(A.notices).toHaveLength(1);
    expect(B.notices).toHaveLength(0);
    expect(B.host.options.onError).toHaveBeenCalledWith('virtual volume request failed: WebGPU device lost');
  });
  it('a volume waiting for approval answers 403 without an error message; the other pages are told (to ask for approval too)', async () => {
    const A = hostPage('A', {});
    const waiting: VolumeProvider = {
      info: segVolume(0).info,
      chunk: async () => Promise.reject(new VolumeError(403, 'review and approve it')),
    };
    const B = hostPage('B', { 'seg:X': CLAIM.inLayers }, { 'seg:X': waiting });
    const res = await createRouter(env([A, B])).route(chunk('X'));
    expect([res.status, replyText(res)]).toEqual([403, 'review and approve it']);
    expect(A.notices).toEqual([expect.objectContaining({ kind: 'hw-volume-error', id: 'X', status: 403 })]);
    expect(B.notices).toHaveLength(0);
    expect(B.host.options.onError).not.toHaveBeenCalled();
  });
});

// ---- pages built from the real page-side pieces: a SegmentationStore behind a VolumeHost, with a layer list
type SP = SegParams & { level: number; doc?: string };
function segPage(
  id: string,
  o: { shown: string[]; approved?: Set<string>; doc?: string; value: number; visible?: boolean; focused?: boolean },
) {
  const compute = vi.fn(async () => [
    { x0: 0, x1: 256, y0: 0, y1: 256, z0: 0, z1: 32, lab: new Uint32Array(256 * 256 * 32).fill(o.value) },
  ]);
  const onBlocked = vi.fn();
  const store: SegmentationStore<SP> = new SegmentationStore<SP>(
    {
      geometry: async () => ({ size: [256, 256, 32], res: [1000, 1000, 1000], vo: [0, 0, 0] }),
      compute,
      allowed: (vid, p) => p.kind !== 'py' || !!o.approved?.has(vid),
      onBlocked,
      render: (p, b) => (p.kind === 'trace' ? new Uint32Array((b[1] - b[0]) * (b[3] - b[2]) * (b[5] - b[4])).fill(o.value) : null),
      displayed: () => o.shown,
      sessionLabels: (p) => (p.kind === 'trace' ? p.doc === o.doc : null),
    },
    'http://h/',
  );
  const host = new VolumeHost(
    { provider: (_w, vid) => store.provider(vid), claim: (_w, vid) => store.claim(vid, o.shown) },
    { visible: () => !!o.visible, focused: () => !!o.focused, onError: vi.fn() },
  );
  const p = page(id, async (m) => {
    if (m.kind === 'hw-claim') {
      p.claims++;
      return host.claimReply(m.which, m.id!);
    }
    p.serves++;
    return host.serve({ which: m.which, id: m.ids!, path: m.path! }, m.rank);
  });
  return Object.assign(p, { host, store, compute, onBlocked, o });
}
const value = (r: VolumeReply) => (r.status === 200 ? new Uint32Array(r.body)[0] : r.status);

describe('two tabs on one link: approval, painted labels, stale owners', () => {
  it("a link's Python layer: tab B's approval works while tab A stays pending (A never runs the code)", async () => {
    const py = SegmentationStore.idOf({ kind: 'py', level: 0, code: 'segment()' });
    const url = (stamp: string) => `precomputed://http://h/virtual/seg/${py}.${stamp}`;
    const A = segPage('A', { shown: [url('s1')], approved: new Set(), value: 1 });
    const B = segPage('B', { shown: [url('s1')], approved: new Set(), value: 2, visible: true, focused: true });
    const r = createRouter(env([A, B]));
    // both blocked: the visible tab answers 403 and asks; the other is told, so it can ask its person too
    expect(value(await r.route(chunk(py + '.s1')))).toBe(403);
    expect(B.onBlocked).toHaveBeenCalledTimes(1);
    expect(A.notices).toEqual([expect.objectContaining({ status: 403, id: py + '.s1' })]);
    expect(A.store.noteRefused(py + '.s1')).toBe(true); // what the hook does with that notice
    expect(A.onBlocked).toHaveBeenCalledTimes(1);
    expect(r.ownerOf({ which: 'seg', id: py + '.s1' })).toBeUndefined(); // a blocked page is never remembered
    // tab A in front: now A answers and B is told
    Object.assign(A.o, { visible: true, focused: true });
    Object.assign(B.o, { visible: false, focused: false });
    expect(value(await r.route(chunk(py + '.s1')))).toBe(403);
    expect(B.notices).toHaveLength(1);
    // the person approves in B, whose layer gets a new stamp: B computes and serves it although A is in front
    B.o.approved!.add(py);
    B.o.shown = [url('s2')];
    expect(value(await r.route(chunk(py + '.s2')))).toBe(2);
    expect(r.ownerOf({ which: 'seg', id: py + '.s2' })).toBe('B');
    // A's own requests (old stamp) are served from B's result; A never computes
    expect(value(await r.route(chunk(py + '.s1'), 'A'))).toBe(2);
    expect([A.compute.mock.calls.length, B.compute.mock.calls.length]).toEqual([0, 1]);
    expect(A.store.blocked(py + '.s1')).toBe(true);
  });
  it('two tabs painting the same document each get their own labels, whoever asks', async () => {
    const tr = SegmentationStore.idOf({ kind: 'trace', level: 0, doc: 'd1' });
    const url = (stamp: string) => `precomputed://http://h/virtual/seg/${tr}.${stamp}`;
    const A = segPage('A', { shown: [url('a-1')], doc: 'd1', value: 1 });
    const D = segPage('D', { shown: [url('d-4')], doc: 'd1', value: 4, visible: true, focused: true });
    const r = createRouter(env([A, D]));
    expect(value(await r.route(chunk(tr + '.a-1'), 'D'))).toBe(1);
    expect(value(await r.route(chunk(tr + '.d-4'), 'A'))).toBe(4);
    expect(value(await r.route(chunk(tr + '.d-4')))).toBe(4);
    expect(value(await r.route(chunk(tr + '.a-1')))).toBe(1);
    // a third tab opened A's link (it has A's URL, not the labels): A still answers while it shows that revision ...
    const E = segPage('E', { shown: [url('a-1')], doc: 'e0', value: 9, visible: true });
    const pages: FakePage[] = [A, D, E];
    const dServes = D.serves;
    const r2 = createRouter(env(pages));
    expect(value(await r2.route(chunk(tr + '.a-1'), 'E'))).toBe(1);
    // ... until A paints on (a new revision): A, remembered for a-1, answers 421 and E rebuilds the link's labels
    // (A's newer labels never reach E) ...
    A.o.shown = [url('a-2')];
    expect(value(await r2.route(chunk(tr + '.a-1')))).toBe(9);
    expect(value(await r2.route(chunk(tr + '.a-2'), 'E'))).toBe(1);
    // ... and never D, which paints the same document
    pages.splice(0, 1);
    expect(value(await r2.route(chunk(tr + '.a-1')))).toBe(9);
    expect(D.serves).toBe(dServes);
    // a late request for a revision nobody shows any more (the next stroke came first) is still answered by its painter
    const r3 = createRouter(env([A]));
    expect(value(await r3.route(chunk(tr + '.a-0')))).toBe(1);
  });
  it('an owner picked on a weak claim is not remembered: a tab still starting claims the link it shows next time', async () => {
    const tr = SegmentationStore.idOf({ kind: 'trace', level: 0, doc: 'd1' });
    const A = segPage('A', { shown: [`precomputed://http://h/virtual/seg/${tr}.a-2`], doc: 'd1', value: 1 });
    let starting = true;
    const D = segPage('D', { shown: [`precomputed://http://h/virtual/seg/${tr}.a-1`], doc: 'd0', value: 4 });
    const answer = D.handle;
    D.handle = (m) => (m.kind === 'hw-claim' && starting ? new Error('no answer in 1 s') : answer(m));
    const r = createRouter(env([A, D]));
    expect(value(await r.route(chunk(tr + '.a-1')))).toBe(1); // only A answers (another revision of its labels)
    expect(r.ownerOf({ which: 'seg', id: tr + '.a-1' })).toBeUndefined();
    starting = false;
    expect(value(await r.route(chunk(tr + '.a-1')))).toBe(4); // D, which shows that revision, rebuilds it
    expect(r.ownerOf({ which: 'seg', id: tr + '.a-1' })).toBe('D');
  });
  it('a remembered owner that dropped the volume answers 421 and the page that shows it is asked', async () => {
    const id = SegmentationStore.idOf({ kind: 'cells', level: 1 });
    const A = segPage('A', { shown: [], value: 1 });
    const B = segPage('B', { shown: [`precomputed://http://h/virtual/seg/${id}.s1`], value: 2 });
    A.store.put({ kind: 'cells', level: 1 }, await A.compute());
    const r = createRouter(env([A, B]));
    expect(value(await r.route(chunk(id + '.s1')))).toBe(1); // A holds it
    A.store.invalidate(id); // A's layer is gone and its result dropped
    expect(value(await r.route(chunk(id + '.s1')))).toBe(2);
    expect(r.ownerOf({ which: 'seg', id: id + '.s1' })).toBe('B');
    expect(A.compute).toHaveBeenCalledTimes(1); // only the call that made A's own result
  });
});

describe('tabs running a hook from before the claim protocol', () => {
  /** an old page: ignores claims (they time out) and answers requests the old way (no status: 200) */
  const oldPage = (id: string, v: number, o: { focused?: boolean } = {}) =>
    Object.assign(
      page(id, (m) => {
        if (m.kind === 'hw-claim') return new Error('no answer in 1 s');
        if (m.path === 'info')
          return { type: 'application/json', body: new TextEncoder().encode(JSON.stringify(segInfo(geomOf()))).buffer };
        return { type: 'application/octet-stream', body: new Uint32Array(64 * 64 * 16).fill(v).buffer };
      }),
      { focused: !!o.focused, visibilityState: 'visible' },
    );
  const geomOf = () => ({
    size: [256, 256, 32] as [number, number, number],
    res: [1000, 1000, 1000] as [number, number, number],
    vo: [0, 0, 0] as [number, number, number],
  });
  it('get the request after a short wait instead of a 503 after two minutes, and keep it', async () => {
    const old = oldPage('O', 6);
    const e = env([hostPage('A', {}), old]);
    const r = createRouter(e);
    expect(value(await r.route(chunk('X')))).toBe(6);
    expect(e.t()).toBeGreaterThanOrEqual(5000);
    expect(e.t()).toBeLessThan(10_000);
    const t1 = e.t();
    expect(value(await r.route(chunk('X')))).toBe(6);
    expect(e.t()).toBe(t1); // remembered: no wait
  });
  it('a page that claims the volume still wins; among silent pages the focused one; off with legacyAfterMs 0', async () => {
    const B = hostPage('B', { 'seg:X': CLAIM.inLayers }, { 'seg:X': segVolume(2) });
    expect(value(await createRouter(env([oldPage('O', 6), B])).route(chunk('X')))).toBe(2);
    expect(value(await createRouter(env([oldPage('O', 6), oldPage('P', 7, { focused: true })])).route(chunk('X')))).toBe(7);
    const e = env([oldPage('O', 6)]);
    expect(value(await createRouter(e, { legacyAfterMs: 0 }).route(chunk('X')))).toBe(503);
    expect(e.t()).toBeGreaterThanOrEqual(120_000);
  });
});
