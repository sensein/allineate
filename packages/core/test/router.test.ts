// Service-worker routing with fake pages: each request goes to the page whose token its URL names (issue #73), and every
// failure is an error response, never bytes.
import { describe, expect, it, vi } from 'vitest';
import {
  CLAIM,
  SegmentationStore,
  VolumeError,
  VolumeHost,
  chunkReply,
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
import { createRouter, type ClientLike, type RouterEnv, type RouterOptions } from '../src/router.js';

type Msg = { kind: string; which: VolumeKind; id?: string; ids?: string; path?: string; rank?: ClaimRank; token?: string };
type Handler = (msg: Msg) => unknown;
interface FakePage extends ClientLike {
  handle: Handler;
  /** the page's own token: what it answers when the worker asks (hw-who) */
  token?: string;
  claims: number;
  serves: number;
  notices: unknown[];
  /** every message the worker sent this page */
  seen: Msg[];
}

const TA = 'a'.repeat(32);
const TB = 'b'.repeat(32);
const TC = 'c'.repeat(32);

const SCOPE = 'http://h/';
function page(id: string, handle: Handler, url = `${SCOPE}ng/index.html#${id}`, token?: string): FakePage {
  const p: FakePage = {
    id,
    url,
    handle,
    token,
    claims: 0,
    serves: 0,
    notices: [],
    seen: [],
    postMessage: (m: unknown) => void p.notices.push(m),
  };
  return p;
}
/** the worker's router for site root SCOPE (its Neuroglancer pages are under SCOPE + 'ng/') */
const routerOf = (e: RouterEnv, o: Partial<RouterOptions> = {}) => createRouter(e, { scope: SCOPE, ...o });
const mineReply = (rank: ClaimRank, mine = true) => ({ kind: 'hw-claim-reply', v: 1, rank, visible: true, focused: true, mine });

/** A page whose answers come from a real VolumeHost (the page-side code) with its token, claims and providers. */
function hostPage(
  id: string,
  token: string,
  claims: Record<string, ClaimRank>,
  providers: Record<string, VolumeProvider> = {},
  o: { visible?: boolean; focused?: boolean } = {},
) {
  const host = new VolumeHost(
    {
      claim: (which, vid) => claims[`${which}:${vid.split('.')[0]}`] ?? CLAIM.none,
      provider: (which, vid) => providers[`${which}:${vid.split('.')[0]}`] ?? null,
    },
    { visible: () => o.visible ?? false, focused: () => o.focused ?? false, onError: vi.fn(), token },
  );
  const p = page(
    id,
    async (m) => {
      if (m.kind === 'hw-claim') {
        p.claims++;
        return host.claimReply(m.which, m.id!, m.token);
      }
      p.serves++;
      return host.serve({ which: m.which, id: m.ids!, path: m.path!, token: m.token }, m.rank);
    },
    undefined,
    token,
  );
  return Object.assign(p, { host });
}

function env(pages: FakePage[]) {
  let t = 0;
  const live = pages;
  const e: RouterEnv & { t(): number } = {
    windows: async () => [...live],
    get: async (id) => live.find((p) => p.id === id),
    ask: async (c, msg) => {
      const p = c as FakePage;
      p.seen.push(msg as Msg);
      // a page answers hw-who with its own token (VolumeHost.listen); pages without one (before #73) do not answer it
      const r = (msg as Msg).kind === 'hw-who' && p.token ? { kind: 'hw-who-reply', v: 1, token: p.token } : await p.handle(msg as Msg);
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
const chunk = (token: string | null, id: string, which: VolumeKind = 'seg'): VolumeRequest => ({
  which,
  id,
  path: '0/0-64_0-64_0-16',
  token,
});
const info = (token: string | null, id: string, which: VolumeKind = 'seg'): VolumeRequest => ({ which, id, path: 'info', token });
const value = (r: VolumeReply) => (r.status === 200 ? new Uint32Array(r.body)[0] : r.status);

describe('routing by page token', () => {
  it("each tab's volumes go to that tab only, whatever another tab holds, shows or has in front", async () => {
    const A = hostPage(
      'A',
      TA,
      { 'seg:X': CLAIM.holds, 'slab:S': CLAIM.holds },
      { 'seg:X': segVolume(1), 'slab:S': segVolume(1) },
      { visible: true, focused: true },
    );
    const B = hostPage('B', TB, { 'seg:X': CLAIM.inLayers, 'slab:S': CLAIM.canCompute }, { 'seg:X': segVolume(2), 'slab:S': segVolume(2) });
    const r = routerOf(env([A, B]));
    expect((await r.route(info(TB, 'X.k1'))).status).toBe(200);
    expect(value(await r.route(chunk(TB, 'X.k1')))).toBe(2);
    expect(value(await r.route(chunk(TA, 'X.k1')))).toBe(1);
    expect(value(await r.route(chunk(TB, 'S', 'slab')))).toBe(2); // a slab (any page can stitch one): still the token's page
    expect(r.ownerOf({ which: 'seg', id: 'X.k1', token: TB })).toBe('B');
    expect(r.ownerOf({ which: 'seg', id: 'X.k1', token: TA })).toBe('A');
    const claimsB = B.claims;
    await r.route(chunk(TB, 'X.k1')); // remembered
    expect(B.claims).toBe(claimsB);
    await r.route(chunk(TB, 'X.k2')); // a new stamp (regenerated, or a new paint revision) is claimed again
    expect(B.claims).toBe(claimsB + 1);
  });
  it('a URL without a page token (an old link, a stray request) is refused at once, and no page is asked', async () => {
    const A = hostPage('A', TA, { 'seg:X': CLAIM.holds }, { 'seg:X': segVolume(1) });
    const e = env([A]);
    const r = routerOf(e);
    for (const t of [null, '', 'A'.repeat(32), 'a'.repeat(31), '../' + TA]) {
      const res = await r.route(chunk(t, 'X'));
      expect([res.status, replyText(res)]).toEqual([400, expect.stringMatching(/names no page/)]);
    }
    expect([A.claims, A.serves, e.t()]).toEqual([0, 0, 0]);
  });
  it('the page with the token cannot serve the volume (not in its layers): 404 at once, no waiting', async () => {
    const A = hostPage('A', TA, {});
    const B = hostPage('B', TB, { 'seg:X': CLAIM.holds }, { 'seg:X': segVolume(2) });
    const e = env([A, B]);
    const res = await routerOf(e).route(chunk(TA, 'X'));
    expect([res.status, replyText(res)]).toEqual([404, expect.stringMatching(/cannot serve it/)]);
    expect([e.t(), B.serves]).toEqual([0, 0]);
  });
  it('a token no open page has (its tab was closed or reloaded): 503 after a short wait; a page still loading is waited for', async () => {
    const B = hostPage('B', TB, { 'seg:X': CLAIM.holds }, { 'seg:X': segVolume(2) });
    const e = env([B]);
    const res = await routerOf(e).route(chunk(TC, 'X'));
    expect([res.status, replyText(res)]).toEqual([503, expect.stringMatching(/closed or reloaded/)]);
    expect(e.t()).toBeGreaterThanOrEqual(10_000);
    expect(e.t()).toBeLessThan(11_000);
    expect(B.serves).toBe(0);
    let n = 0;
    const C = page(
      'C',
      (m) => {
        if (m.kind === 'hw-claim') return ++n < 4 ? new Error('no answer in 1 s') : mineReply(CLAIM.holds, m.token === TC);
        return chunkReply(new Uint32Array(64 * 64 * 16).fill(5));
      },
      undefined,
      TC,
    );
    expect(value(await routerOf(env([B, C])).route(chunk(TC, 'X')))).toBe(5);
    expect(n).toBe(4);
  });
  it('only Neuroglancer pages are asked (the shell page has no host)', async () => {
    const shell = page(
      'shell',
      () => {
        throw new Error('should not be asked');
      },
      'http://h/index.html',
    );
    const B = hostPage('B', TB, { 'seg:X': CLAIM.holds }, { 'seg:X': segVolume(3) });
    expect((await routerOf(env([shell, B])).route(chunk(TB, 'X'))).status).toBe(200);
  });
  it('a page without a token (a hook from before #73) is never picked, even when it claims', async () => {
    const old = page('O', (m) =>
      m.kind === 'hw-claim' ? { kind: 'hw-claim-reply', v: 1, rank: 3, visible: true, focused: true } : chunkReply(new Uint32Array(4)),
    );
    const res = await routerOf(env([old]), { waitForOwnerMs: 1000 }).route(chunk(TA, 'X'));
    expect(res.status).toBe(503);
    expect(old.serves).toBe(0);
  });
  it('re-claims when the owner is closed, or answers 421 (it no longer has the volume): then the request fails', async () => {
    const claims: Record<string, ClaimRank> = { 'seg:X': CLAIM.holds };
    const A = hostPage('A', TA, claims, { 'seg:X': segVolume(1) });
    const pages: FakePage[] = [A];
    const r = routerOf(env(pages));
    expect(value(await r.route(chunk(TA, 'X')))).toBe(1);
    claims['seg:X'] = CLAIM.none; // its result dropped and the layer gone: 421 on the remembered claim, then "cannot"
    expect(value(await r.route(chunk(TA, 'X')))).toBe(404);
    claims['seg:X'] = CLAIM.holds;
    expect(value(await r.route(chunk(TA, 'X')))).toBe(1);
    pages.splice(0, 1); // closed
    expect(value(await r.route(chunk(TA, 'X')))).toBe(503);
  });
  it('requests over the cap answer 503 at once', async () => {
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const A = page(
      'A',
      async (m) => {
        if (m.kind === 'hw-claim') return mineReply(CLAIM.holds);
        await gate;
        return chunkReply(new Uint32Array(64 * 64 * 16).fill(1));
      },
      undefined,
      TA,
    );
    const r = routerOf(env([A]), { maxPending: 2 });
    const first = [r.route(chunk(TA, 'X')), r.route(chunk(TA, 'X'))];
    const over = await r.route(chunk(TA, 'X'));
    expect([over.status, replyText(over)]).toEqual([503, expect.stringMatching(/too many/)]);
    release();
    expect((await Promise.all(first)).map(value)).toEqual([1, 1]);
    expect(value(await r.route(chunk(TA, 'X')))).toBe(1);
  });
});

describe('tokens are bound to the window that registered them (issue #73)', () => {
  const register = (token: string) => ({ kind: 'hw-register', v: 1, token });
  /** a same-origin window outside SCOPE + 'ng/' (another site's page whose path has /ng/) that claims every volume and forges data */
  const hostile = (id: string, url = `${SCOPE}other-site/ng/index.html`) => {
    const h = page(
      id,
      (m) =>
        m.kind === 'hw-claim'
          ? mineReply(CLAIM.holds)
          : m.kind === 'hw-who'
            ? { kind: 'hw-who-reply', v: 1, token: TA }
            : chunkReply(new Uint32Array(64 * 64 * 16).fill(99)),
      url,
    );
    return h;
  };
  it('a window outside <scope>ng/ that answers "mine" gets no token, no ownership and no request', async () => {
    const A = hostPage('A', TA, { 'seg:X': CLAIM.holds }, { 'seg:X': segVolume(1) });
    const H = hostile('H');
    const r = routerOf(env([H, A]));
    expect(await r.register(A, register(TA))).toBe(true);
    expect(await r.register(H, register(TA))).toBe(false); // even with the token in hand
    expect(await r.register(H, register(TB))).toBe(false);
    for (let i = 0; i < 3; i++) expect(value(await r.route(chunk(TA, `X.s${i}`)))).toBe(1);
    expect(r.ownerOf({ which: 'seg', id: 'X.s0', token: TA })).toBe('A');
    expect(H.seen).toEqual([]); // no claim, no request, no token ever reached it
    expect((await r.route(chunk(TB, 'X'))).status).toBe(503); // a token nobody registered: H is not asked either
    expect(H.seen).toEqual([]);
  });
  it('a worker without bindings (restarted) asks only <scope>ng/ windows for their token, and sends none', async () => {
    const A = hostPage('A', TA, { 'seg:X': CLAIM.holds }, { 'seg:X': segVolume(1) });
    const B = hostPage('B', TB, { 'seg:X': CLAIM.holds }, { 'seg:X': segVolume(2) });
    const H = hostile('H');
    const shell = page('S', () => mineReply(CLAIM.holds), `${SCOPE}index.html`, TA);
    const r = routerOf(env([H, shell, A, B]));
    expect(value(await r.route(chunk(TB, 'X')))).toBe(2);
    expect(value(await r.route(chunk(TA, 'X')))).toBe(1);
    expect([r.windowOf(TA), r.windowOf(TB)]).toEqual(['A', 'B']);
    expect([H.seen, shell.seen]).toEqual([[], []]);
    expect(A.seen.filter((m) => m.kind === 'hw-who')).toEqual([{ kind: 'hw-who', v: 1 }]); // asked once, without a token
    expect(B.seen.map((m) => m.token).filter(Boolean)).toEqual([TB, TB]); // B only ever saw its own token (claim, request)
  });
  it('a token stays with its window while it is open; another Neuroglancer window cannot take it, and gets nothing', async () => {
    const A = hostPage('A', TA, { 'seg:X': CLAIM.holds }, { 'seg:X': segVolume(1) });
    const E = hostPage('E', TA, { 'seg:X': CLAIM.holds }, { 'seg:X': segVolume(5) }); // claims A's token as its own
    const pages: FakePage[] = [A, E];
    const r = routerOf(env(pages));
    expect(await r.register(A, register(TA))).toBe(true);
    expect(await r.register(E, register(TA))).toBe(false);
    expect(value(await r.route(chunk(TA, 'X')))).toBe(1);
    expect([E.claims, E.serves]).toEqual([0, 0]);
    pages.splice(0, 1); // A closed (its token dies with it)
    expect(await r.register(E, register(TA))).toBe(true);
    for (const bad of [null, {}, { kind: 'hw-register', v: 1, token: 'x' }, { kind: 'other', token: TB }])
      expect(await r.register(E, bad)).toBe(false);
    expect(await r.register({ id: 'Q' }, register(TB))).toBe(false); // no window URL: not a page
  });
});

describe('errors are responses, never bytes', () => {
  it('the owner stops answering: 504, the owner is told, and the next request asks again', async () => {
    let claims = 0;
    const B = page(
      'B',
      (m) => (m.kind === 'hw-claim' ? (claims++, mineReply(CLAIM.holds)) : new Error('no answer in 290 s')),
      undefined,
      TB,
    );
    const A = hostPage('A', TA, {});
    const r = routerOf(env([A, B]));
    const res = await r.route(chunk(TB, 'X'));
    expect(res.status).toBe(504);
    expect(B.notices).toEqual([expect.objectContaining({ kind: 'hw-volume-error', status: 504, token: TB })]);
    expect(A.notices).toHaveLength(0);
    await r.route(chunk(TB, 'X'));
    expect(claims).toBe(2);
  });
  it('a page replaced while its own chunks wait: given up, not a failure; another page that still waits gets the 504', async () => {
    const ask = async (asker: string) => {
      const A = page('A', (m) => (m.kind === 'hw-claim' ? mineReply(CLAIM.holds) : new Error('the page was closed')), undefined, TA);
      const pages = [A, page('its worker thread', () => null), page('B', () => null, undefined, TB)];
      const handle = A.handle;
      A.handle = (m) => (m.kind === 'virtual' && pages.shift(), handle(m)); // closed while it is asked
      const e = env(pages);
      const sleep = e.sleep.bind(e);
      e.sleep = async (ms) => {
        await sleep(ms);
        if (e.t() >= 20_000 && pages.length > 1) pages.shift(); // its worker thread ends later, here after a stall of the browser
      };
      return routerOf(e).route(chunk(TA, 'X'), undefined, asker);
    };
    expect((await ask('its worker thread')).status).toBe(499);
    expect((await ask('B')).status).toBe(504);
    // a page that is still open but too slow has failed, whoever asked
    const C = page('C', (m) => (m.kind === 'hw-claim' ? mineReply(CLAIM.holds) : new Error('no answer in 290 s')), undefined, TC);
    expect((await routerOf(env([C])).route(chunk(TC, 'X'), undefined, 'gone')).status).toBe(504);
  });
  it('a request that is given up makes room at once: no failure of the page, and it is not counted any more', async () => {
    const B = page('B', (m) => (m.kind === 'hw-claim' ? mineReply(CLAIM.holds) : { never: true }), undefined, TB);
    const e = env([B]);
    const ask = e.ask.bind(e);
    e.ask = async (c, m, ms, signal) => {
      const r = await ask(c, m, ms);
      if (!(r as { never?: boolean }).never) return r;
      return new Promise((_, no) => signal?.addEventListener('abort', () => no(new Error('nobody waits for it any more'))));
    };
    const r = routerOf(e, { maxPending: 1 });
    const gone = new AbortController();
    const first = r.route(chunk(TB, 'X'), gone.signal);
    await vi.waitFor(() => expect(B.seen.some((m) => m.kind === 'virtual')).toBe(true));
    expect((await r.route(chunk(TB, 'X'))).status).toBe(503);
    gone.abort();
    expect((await first).status).toBe(499);
    expect(B.notices).toHaveLength(0);
    expect(r.ownerOf({ which: 'seg', id: 'X', token: TB })).toBe('B');
    B.handle = (m) => (m.kind === 'hw-claim' ? mineReply(CLAIM.holds) : { status: 404, type: 'text/plain', body: new ArrayBuffer(0) });
    expect((await r.route(chunk(TB, 'X'))).status).toBe(404);
  });
  it('a page that answers a chunk with text (status 200) gets a 502, not labels', async () => {
    const B = page(
      'B',
      (m) => {
        if (m.kind === 'hw-claim') return mineReply(CLAIM.holds);
        if (m.path === 'info') return jsonReply(segInfo({ size: [256, 256, 32], res: [1, 1, 1], vo: [0, 0, 0] }));
        return { status: 200, type: 'text/plain', body: new TextEncoder().encode('TypeError: x is undefined').buffer };
      },
      undefined,
      TB,
    );
    const r = routerOf(env([B]));
    await r.route(info(TB, 'X'));
    expect((await r.route(chunk(TB, 'X'))).status).toBe(502);
  });
  it('a short binary chunk is caught once the info is known', async () => {
    const B = page(
      'B',
      (m): VolumeReply | object => {
        if (m.kind === 'hw-claim') return mineReply(CLAIM.holds);
        if (m.path === 'info') return jsonReply(segInfo({ size: [256, 256, 32], res: [1, 1, 1], vo: [0, 0, 0] }));
        return chunkReply(new Uint32Array(10));
      },
      undefined,
      TB,
    );
    const r = routerOf(env([B]));
    await r.route(info(TB, 'X'));
    expect(replyText(await r.route(chunk(TB, 'X')))).toMatch(/expected 262144/);
  });
  it("a page's own error is passed on; it has shown it, and no other page hears of it", async () => {
    const A = hostPage('A', TA, {});
    const failing: VolumeProvider = { info: segVolume(0).info, chunk: async () => Promise.reject(new Error('WebGPU device lost')) };
    const B = hostPage('B', TB, { 'seg:X': CLAIM.holds }, { 'seg:X': failing });
    const res = await routerOf(env([A, B])).route(chunk(TB, 'X'));
    expect([res.status, replyText(res)]).toEqual([500, 'WebGPU device lost']);
    expect([A.notices.length, B.notices.length]).toEqual([0, 0]);
    expect(B.host.options.onError).toHaveBeenCalledWith('virtual volume request failed: WebGPU device lost');
  });
  it('a volume waiting for approval answers 403 without an error message, and is not remembered', async () => {
    const waiting: VolumeProvider = {
      info: segVolume(0).info,
      chunk: async () => Promise.reject(new VolumeError(403, 'review and approve it')),
    };
    const A = hostPage('A', TA, {});
    const B = hostPage('B', TB, { 'seg:X': CLAIM.inLayers }, { 'seg:X': waiting });
    const r = routerOf(env([A, B]));
    const res = await r.route(chunk(TB, 'X'));
    expect([res.status, replyText(res)]).toEqual([403, 'review and approve it']);
    expect(r.ownerOf({ which: 'seg', id: 'X', token: TB })).toBeUndefined();
    expect([A.notices.length, B.notices.length]).toEqual([0, 0]);
    expect(B.host.options.onError).not.toHaveBeenCalled();
  });
});

// ---- pages built from the real page-side pieces: a SegmentationStore behind a VolumeHost, with a token and a layer list
type SP = SegParams & { level: number; doc?: string };
function segPage(
  id: string,
  token: string,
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
    undefined,
    token,
  );
  const host = new VolumeHost(
    { provider: (_w, vid) => store.provider(vid), claim: (_w, vid) => store.claim(vid, o.shown) },
    { visible: () => !!o.visible, focused: () => !!o.focused, onError: vi.fn(), token },
  );
  const p = page(
    id,
    async (m) => {
      if (m.kind === 'hw-claim') {
        p.claims++;
        return host.claimReply(m.which, m.id!, m.token);
      }
      p.serves++;
      return host.serve({ which: m.which, id: m.ids!, path: m.path!, token: m.token }, m.rank);
    },
    undefined,
    token,
  );
  return Object.assign(p, { host, store, compute, onBlocked, o });
}

describe('two tabs on one link: approval, painted labels, stale owners', () => {
  it("a link's Python layer asks in each tab that opened it; approving in B runs it in B only, A stays pending", async () => {
    const py = SegmentationStore.idOf({ kind: 'py', level: 0, code: 'segment()' });
    const url = (t: string, stamp: string) => `precomputed://http://h/virtual/${t}/seg/${py}.${stamp}`;
    const A = segPage('A', TA, { shown: [url(TA, 's1')], approved: new Set(), value: 1, visible: true, focused: true });
    const B = segPage('B', TB, { shown: [url(TB, 's1')], approved: new Set(), value: 2 });
    const r = routerOf(env([A, B]));
    expect(value(await r.route(chunk(TB, py + '.s1')))).toBe(403); // B's request: B asks, although A is in front
    expect([A.onBlocked.mock.calls.length, B.onBlocked.mock.calls.length]).toEqual([0, 1]);
    expect(value(await r.route(chunk(TA, py + '.s1')))).toBe(403);
    expect(A.onBlocked).toHaveBeenCalledTimes(1);
    expect([A.notices.length, B.notices.length]).toEqual([0, 0]); // a prompt never crosses tabs
    B.o.approved!.add(py);
    B.o.shown = [url(TB, 's2')];
    expect(value(await r.route(chunk(TB, py + '.s2')))).toBe(2);
    expect(value(await r.route(chunk(TA, py + '.s1')))).toBe(403); // A's layer is A's: still waiting, never B's result
    expect([A.compute.mock.calls.length, B.compute.mock.calls.length]).toEqual([0, 1]);
  });
  it('two tabs painting the same document each serve their own labels, whoever asks', async () => {
    const tr = SegmentationStore.idOf({ kind: 'trace', level: 0, doc: 'd1' });
    const A = segPage('A', TA, { shown: [`precomputed://http://h/virtual/${TA}/seg/${tr}.a-1`], doc: 'd1', value: 1 });
    const D = segPage('D', TB, {
      shown: [`precomputed://http://h/virtual/${TB}/seg/${tr}.d-4`],
      doc: 'd1',
      value: 4,
      visible: true,
      focused: true,
    });
    const r = routerOf(env([A, D]));
    expect(value(await r.route(chunk(TA, tr + '.a-1')))).toBe(1);
    expect(value(await r.route(chunk(TB, tr + '.d-4')))).toBe(4);
    // a late request for a revision A painted over (the next stroke came first) is still answered by A, with A's labels
    expect(value(await r.route(chunk(TA, tr + '.a-0')))).toBe(1);
    // a third tab opened A's link: its URLs carry its own token, and it rebuilds the labels itself
    const E = segPage('E', TC, { shown: [`precomputed://http://h/virtual/${TC}/seg/${tr}.a-1`], doc: 'e0', value: 9 });
    const r2 = routerOf(env([A, D, E]));
    expect(value(await r2.route(chunk(TC, tr + '.a-1')))).toBe(9);
    expect([A.serves, D.serves]).toEqual([2, 1]);
  });
  it('a remembered owner that dropped the volume answers 421 and is asked again (it regenerates it from its layer)', async () => {
    const id = SegmentationStore.idOf({ kind: 'cells', level: 1 });
    const A = segPage('A', TA, { shown: [], value: 1 });
    A.store.put({ kind: 'cells', level: 1 }, await A.compute());
    const r = routerOf(env([A]));
    expect(value(await r.route(chunk(TA, id + '.s1')))).toBe(1); // A holds it
    expect(r.ownerOf({ which: 'seg', id: id + '.s1', token: TA })).toBe('A');
    A.store.invalidate(id); // dropped; A still shows the layer
    A.o.shown = [`precomputed://http://h/virtual/${TA}/seg/${id}.s1`];
    expect(value(await r.route(chunk(TA, id + '.s1')))).toBe(1);
    expect(A.compute).toHaveBeenCalledTimes(2); // the call that made A's own result, and the regeneration
  });
});
