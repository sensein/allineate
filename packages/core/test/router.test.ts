// Service-worker routing with fake pages: each request goes to the page that owns the volume, and every failure is an
// error response (and a notice to the pages), never bytes.
import { describe, expect, it, vi } from 'vitest';
import {
  CLAIM,
  VolumeError,
  VolumeHost,
  chunkReply,
  errorReply,
  jsonReply,
  replyText,
  segInfo,
  type ClaimRank,
  type VolumeKind,
  type VolumeProvider,
  type VolumeReply,
  type VolumeRequest,
} from '../src/index.js';
import { createRouter, type ClientLike, type RouterEnv } from '../src/router.js';

type Handler = (msg: { kind: string; which: VolumeKind; id?: string; ids?: string; path?: string }) => unknown;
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
    return host.serve({ which: m.which, id: m.ids!, path: m.path! });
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
  it("two tabs: tab B's segmentation is served by B, not by the tab that comes first; one claim round per volume", async () => {
    const A = hostPage('A', {}, {}, { visible: true });
    const B = hostPage('B', { 'seg:X': CLAIM.holds }, { 'seg:X': segVolume(7) });
    const r = createRouter(env([A, B]));
    expect((await r.route(info('X'))).status).toBe(200);
    const c = await r.route(chunk('X.k1'));
    expect(c.status).toBe(200);
    expect(new Uint32Array(c.body)[0]).toBe(7);
    expect(r.ownerOf({ which: 'seg', id: 'X' })).toBe('B');
    expect(A.serves).toBe(0);
    expect(B.claims).toBe(1);
    await r.route(chunk('X'));
    expect(B.claims).toBe(1);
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
  it('a volume waiting for approval answers 403 without error notices (its page asks for approval once)', async () => {
    const A = hostPage('A', {});
    const waiting: VolumeProvider = {
      info: segVolume(0).info,
      chunk: async () => Promise.reject(new VolumeError(403, 'review and approve it')),
    };
    const B = hostPage('B', { 'seg:X': CLAIM.inLayers }, { 'seg:X': waiting });
    const res = await createRouter(env([A, B])).route(chunk('X'));
    expect([res.status, replyText(res)]).toEqual([403, 'review and approve it']);
    expect([A.notices.length, B.notices.length]).toEqual([0, 0]);
    expect(B.host.options.onError).not.toHaveBeenCalled();
  });
});
