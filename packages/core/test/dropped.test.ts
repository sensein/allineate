// Requests that Neuroglancer dropped (issue #279): the service worker hears of each, and its place is free at once.
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';
import { droppedNumbers, DroppedRequests, REQUEST_NUMBER } from '../src/dropped.js';
import { createRouter, type ClientLike } from '../src/router.js';

const SCOPE = 'https://h/allineate/';
const TOKEN = 'a'.repeat(32);
const at = (path: string) => `${SCOPE}virtual/${TOKEN}/slab/x/${path}`;
const tick = () => new Promise((r) => setTimeout(r, 0));

/** the module that the patch adds to Neuroglancer's worker, run with `fetch` */
function inWorker(fetch: (url: string, init: RequestInit) => Promise<unknown>) {
  const patch = fs.readFileSync(new URL('../../../scripts/neuroglancer/dropped-requests.patch', import.meta.url), 'utf8');
  const added = patch.slice(patch.indexOf('+++ b/src/util/dropped_requests.ts')).split('\n').slice(2);
  const code = added.map((l) => l.slice(1)).join('\n').replace('export {};', ''); // prettier-ignore
  const box = { fetch, location: { origin: 'https://h' }, crypto, Headers, queueMicrotask };
  vm.runInNewContext(transformSync(code, { loader: 'ts' }).code, box);
  return box.fetch;
}

/** the service worker, with a page that answers nothing until `answer(path)` */
function site(maxPending = 512) {
  const page: ClientLike = { id: 'P', url: `${SCOPE}ng/index.html`, postMessage: () => {} };
  const waiting = new Map<string, () => void>();
  const stopped: string[] = [];
  const router = createRouter(
    {
      windows: async () => [page],
      get: async (id) => (id === 'P' ? page : undefined),
      ask: (_c, m, _ms, signal) => {
        const msg = m as { kind: string; path: string };
        if (msg.kind === 'hw-claim')
          return Promise.resolve({ kind: 'hw-claim-reply', v: 1, rank: 3, visible: true, focused: true, mine: true });
        return new Promise((ok, no) => {
          waiting.set(msg.path, () => ok({ status: 200, type: 'application/octet-stream', body: new ArrayBuffer(8) }));
          signal?.addEventListener('abort', () => (stopped.push(msg.path), no(new Error('given up'))));
        });
      },
      sleep: () => Promise.resolve(),
      now: () => 0,
    },
    { scope: SCOPE, maxPending },
  );
  void router.register(page, { kind: 'hw-register', v: 1, token: TOKEN });
  const dropped = new DroppedRequests();
  /** what the browser does with a fetch: an abort ends it, and the service worker hears nothing of that */
  const fetch = (url: string, init: RequestInit = {}) => {
    const numbers = droppedNumbers(url, SCOPE);
    if (numbers) return Promise.resolve(numbers.forEach((n) => dropped.drop(n)));
    const req = { which: 'slab' as const, id: 'x', path: url.split('/slab/x/')[1]!, token: TOKEN };
    const r = dropped.serve(new Headers(init.headers).get(REQUEST_NUMBER), undefined, (signal) => router.route(req, signal));
    const gone = new Promise((_, no) => init.signal?.addEventListener('abort', () => no(new Error('aborted'))));
    return Promise.race([r, gone]);
  };
  return { router, dropped, fetch, waiting, stopped };
}

describe('dropped requests', () => {
  it('many are dropped: each place is free at once, and the page stops', async () => {
    const { router, fetch, stopped } = site(100);
    const ask = inWorker(fetch);
    const view = new AbortController();
    const old = Array.from({ length: 100 }, (_, i) => ask(at(`0/${i}`), { signal: view.signal }).catch((e: Error) => e.message));
    await vi.waitFor(() => expect(router.pending()).toBe(100));
    await tick();
    expect(await ask(at('0/new'), {})).toMatchObject({ status: 503 }); // no place is left
    view.abort();
    expect(new Set(await Promise.all(old))).toEqual(new Set(['aborted']));
    await tick();
    expect(router.pending()).toBe(0);
    expect(stopped).toHaveLength(100);
  });
  it('the same part, asked for again right after, is another request', async () => {
    const { router, fetch, waiting, stopped } = site();
    const ask = inWorker(fetch);
    const view = new AbortController();
    const first = ask(at('0/a'), { signal: view.signal }).catch((e: Error) => e.message);
    await vi.waitFor(() => expect(waiting.has('0/a')).toBe(true));
    view.abort();
    const again = ask(at('0/a'), { signal: new AbortController().signal });
    expect(await first).toBe('aborted');
    await tick();
    expect([router.pending(), stopped]).toEqual([1, ['0/a']]);
    waiting.get('0/a')!();
    expect(await again).toMatchObject({ status: 200 });
    expect(router.pending()).toBe(0);
  });
  it('a number that comes before its request ends it as soon as it comes, and only that one', async () => {
    const dropped = new DroppedRequests();
    dropped.drop('k-1');
    const ended = (n: string | null, own?: AbortSignal) => dropped.serve(n, own, async (signal) => signal.aborted);
    expect(await ended('k-1')).toBe(true);
    expect(await ended('k-2')).toBe(false);
    expect(await ended(null)).toBe(false);
    dropped.drop('k-2'); // answered already
    expect(await ended('k-3')).toBe(false);
    expect(await ended('k-4', AbortSignal.abort())).toBe(true); // a browser that says so itself
  });
  it('two tabs share the service worker: what one drops stays for the other', async () => {
    const { router, fetch, stopped, waiting } = site();
    const [a, b] = [inWorker(fetch), inWorker(fetch)];
    const view = new AbortController();
    const mine = a(at('0/a'), { signal: view.signal }).catch((e: Error) => e.message);
    const other = b(at('0/b'), { signal: new AbortController().signal }); // the first request of each
    await vi.waitFor(() => expect(waiting.size).toBe(2));
    view.abort();
    expect(await mine).toBe('aborted');
    await tick();
    expect([router.pending(), stopped]).toEqual([1, ['0/a']]);
    waiting.get('0/b')!();
    expect(await other).toMatchObject({ status: 200 });
  });
  it('without a service worker, or with an older one, nothing is said', async () => {
    const told: string[] = [];
    const ask = inWorker((url, init) => {
      if (url.includes('/virtual/dropped?')) return (told.push(url), Promise.reject(new TypeError('Failed to fetch')));
      return new Promise((_, no) => init.signal!.addEventListener('abort', () => no(new Error('aborted'))));
    });
    const view = new AbortController();
    const all = [1, 2, 3].map((i) => ask(at(`0/${i}`), { signal: view.signal }).catch((e: Error) => e.message));
    view.abort();
    expect(await Promise.all(all)).toEqual(['aborted', 'aborted', 'aborted']);
    await tick(); // an error that nobody takes would fail this test
    expect(told).toEqual([expect.stringMatching(/^https:\/\/h\/allineate\/virtual\/dropped\?[\w-]{36}=1,2,3$/)]); // together, to this site
  });
  it('keeps few numbers of requests that never come, and not for long', async () => {
    const dropped = new DroppedRequests();
    for (let i = 0; i < 1100; i++) dropped.drop(`k-${i}`);
    const ended = (n: string) => dropped.serve(n, undefined, async (signal) => signal.aborted);
    expect([await ended('k-99'), await ended('k-100'), await ended('k-1099')]).toEqual([false, true, true]);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    dropped.drop('k-new');
    vi.restoreAllMocks();
    expect([await ended('k-1098'), await ended('k-new')]).toEqual([false, true]);
  });
  it('leaves all other requests as they are', async () => {
    const seen: [string, RequestInit | undefined][] = [];
    const ask = inWorker(async (url, init) => void seen.push([url, init]));
    const init = { signal: new AbortController().signal, headers: { range: 'bytes=0-1' } };
    await ask('https://dandiarchive.s3.amazonaws.com/zarr/virtual/0', init);
    await ask(at('info'), { headers: init.headers });
    expect(seen.map(([, i]) => i)).toEqual([init, { headers: init.headers }]);
    await ask(at('0/a'), init);
    const headers = new Headers(seen[2]![1]!.headers);
    expect([headers.get('range'), !!headers.get(REQUEST_NUMBER)]).toEqual(['bytes=0-1', true]);
  });
  it('reads the numbers of this site only', () => {
    expect(droppedNumbers(`${SCOPE}virtual/dropped?k=1,2`, SCOPE)).toEqual(['k-1', 'k-2']);
    expect(droppedNumbers(`${SCOPE}pr-7/virtual/dropped?k=1`, SCOPE)).toBeNull();
    expect(droppedNumbers(at('0/a'), SCOPE)).toBeNull();
  });
});
